import { readFileSync } from 'node:fs';
import type { EvolvesToEdge, ExtractedGraph, PokemonNode } from './types.ts';

export interface RegionalOverridesFile {
  schemaVersion: 'overrides-v1';
  evolutionEdges: Array<{
    from: string;
    to: string;
    trigger: 'level-up' | 'trade' | 'use-item' | 'other';
    minLevel?: number | null;
    item?: string | null;
    requiresTrade: boolean;
    requiresStone: boolean;
    requiresItem: boolean;
    requiresFriendship?: boolean;
    timeOfDay?: 'day' | 'night' | 'dusk' | null;
    genderRequired?: 'male' | 'female' | null;
    conditionNote?: string | null;
  }>;
  formFlags: Array<{
    slug: string;
    isRegional: boolean;
    region: 'alola' | 'galar' | 'hisui' | 'paldea';
    requiresEverstoneForForm: boolean;
  }>;
}

const MALE_ONLY_SLUGS = new Set([
  'indeedee-male',
  'meowstic-male',
  'oinkologne-male',
  'basculegion-male',
]);

const FEMALE_ONLY_SLUGS = new Set([
  'indeedee-female',
  'meowstic-female',
  'oinkologne-female',
  'basculegion-female',
]);

export const SPECIAL_CONDITION_NOTES: Record<string, string> = {
  'pawmo->pawmot': "Walk 1,000 steps in Let's Go! mode and level up",
  'bramblin->brambleghast': "Walk 1,000 steps in Let's Go! mode and level up",
  'rellor->rabsca': "Walk 1,000 steps in Let's Go! mode and level up",
  'finizen->palafin': 'Level up at Lv. 38+ in Union Circle multiplayer',
  'bisharp->kingambit': "Defeat 3 Bisharp holding Leader's Crest and level up",
  'primeape->annihilape': 'Use Rage Fist 20 times and level up',
  'gimmighoul->gholdengo': 'Level up with 999 Gimmighoul Coins',
  'dipplin->hydrapple': 'Level up knowing Dragon Cheer',
  'toxel->toxtricity-amped': 'Level up at Lv. 30+ (Nature-dependent form)',
  'toxel->toxtricity-low-key': 'Level up at Lv. 30+ (Nature-dependent form)',
  'tyrogue->hitmonlee': 'Level up at Lv. 20+ (Attack > Defense)',
  'tyrogue->hitmonchan': 'Level up at Lv. 20+ (Attack < Defense)',
  'tyrogue->hitmontop': 'Level up at Lv. 20+ (Attack == Defense)',
};

const REGION_PREFIX: Record<string, string> = {
  alola: 'Alolan',
  galar: 'Galarian',
  hisui: 'Hisuian',
  paldea: 'Paldean',
};

function buildAliases(node: PokemonNode, speciesBaseName: string): string[] {
  const aliases = new Set<string>([node.name, node.slug]);
  if (node.isRegional && node.region && REGION_PREFIX[node.region]) {
    aliases.add(`${REGION_PREFIX[node.region]} ${speciesBaseName}`);
  }
  if (node.slug.endsWith('-male')) {
    aliases.add(`Male ${speciesBaseName}`);
  } else if (node.slug.endsWith('-female')) {
    aliases.add(`Female ${speciesBaseName}`);
  }
  return Array.from(aliases).sort();
}

/**
 * Applies mandatory Strict Gen 9 overrides, regional evolutions, lineage
 * pre-computation (`baseStageSlug`, `firstBreedableStageSlug`), English aliases,
 * and deterministic sorting.
 */
export function postprocessGraph(
  graph: ExtractedGraph,
  overridesPath: string
): ExtractedGraph {
  const overrides = JSON.parse(readFileSync(overridesPath, 'utf8')) as RegionalOverridesFile;
  if (overrides.schemaVersion !== 'overrides-v1') {
    throw new Error(`Unsupported overrides schemaVersion: ${String(overrides.schemaVersion)}`);
  }

  const pokeBySlug = new Map<string, PokemonNode>();
  const defaultBySpecies = new Map<string, PokemonNode>();
  for (const p of graph.pokemon) {
    pokeBySlug.set(p.slug, p);
    if (p.isDefault) {
      defaultBySpecies.set(p.speciesSlug, p);
    }
  }

  // 1. Mono-sex dimorphism & ursaluna-bloodmoon overrides
  for (const p of graph.pokemon) {
    if (MALE_ONLY_SLUGS.has(p.slug)) {
      p.genderRate = 0;
      p.canBeMale = true;
      p.canBeFemale = false;
      p.isGenderless = false;
    } else if (FEMALE_ONLY_SLUGS.has(p.slug)) {
      p.genderRate = 8;
      p.canBeMale = false;
      p.canBeFemale = true;
      p.isGenderless = false;
    }
    if (p.slug === 'ursaluna-bloodmoon') {
      p.canBreed = false;
    }
  }

  // Replace ursaluna-bloodmoon egg group link with no-eggs to preserve canBreed == false iff no-eggs
  const inEggGroup = graph.inEggGroup.filter((e) => e.from !== 'ursaluna-bloodmoon');
  if (pokeBySlug.has('ursaluna-bloodmoon')) {
    inEggGroup.push({ from: 'ursaluna-bloodmoon', to: 'no-eggs' });
  }

  // 2. Regional form flags
  for (const flag of overrides.formFlags) {
    const p = pokeBySlug.get(flag.slug);
    if (p) {
      p.isRegional = flag.isRegional;
      p.region = flag.region;
      p.requiresEverstoneForForm = flag.requiresEverstoneForForm;
    }
  }

  // 3. Merge evolution edges, filter to Strict SV endpoints, forbid phione -> manaphy
  const edgeMap = new Map<string, EvolvesToEdge>();
  for (const e of graph.evolvesTo) {
    if (e.from === 'phione' && e.to === 'manaphy') continue;
    if (!pokeBySlug.has(e.from) || !pokeBySlug.has(e.to)) continue;
    edgeMap.set(`${e.from}->${e.to}`, e);
  }

  for (const ov of overrides.evolutionEdges) {
    if (!pokeBySlug.has(ov.from) || !pokeBySlug.has(ov.to)) continue;
    const ovFromSpecies = pokeBySlug.get(ov.from)!.speciesSlug;
    // Remove spurious default-species evolution edge (e.g. wooper -> clodsire) when a regional variety owns -> ov.to
    for (const [key, existing] of edgeMap.entries()) {
      if (
        existing.to === ov.to &&
        existing.from !== ov.from &&
        pokeBySlug.get(existing.from)?.speciesSlug === ovFromSpecies
      ) {
        edgeMap.delete(key);
      }
    }
    edgeMap.set(`${ov.from}->${ov.to}`, {
      from: ov.from,
      to: ov.to,
      props: {
        trigger: ov.trigger,
        minLevel: ov.minLevel ?? null,
        item: ov.item ?? null,
        requiresTrade: ov.requiresTrade,
        requiresStone: ov.requiresStone,
        requiresItem: ov.requiresStone ? true : ov.requiresItem,
        requiresFriendship: ov.requiresFriendship ?? false,
        timeOfDay: ov.timeOfDay ?? null,
        genderRequired: ov.genderRequired ?? null,
        conditionNote: ov.conditionNote ?? null,
      },
    });
  }

  // Enforce requiresStone => requiresItem and apply special SV condition notes
  const evolvesTo = Array.from(edgeMap.values()).map((e) => {
    const noteKey = `${e.from}->${e.to}`;
    const specialNote = SPECIAL_CONDITION_NOTES[noteKey];
    return {
      from: e.from,
      to: e.to,
      props: {
        ...e.props,
        requiresItem: e.props.requiresStone ? true : e.props.requiresItem,
        conditionNote: specialNote ?? e.props.conditionNote ?? null,
      },
    };
  });

  // 4. Compute baseStageSlug & firstBreedableStageSlug
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, string[]>();
  for (const e of evolvesTo) {
    if (!parentOf.has(e.to)) {
      parentOf.set(e.to, e.from);
    }
    const list = childrenOf.get(e.from) ?? [];
    list.push(e.to);
    childrenOf.set(e.from, list);
  }

  for (const p of graph.pokemon) {
    if (p.slug === 'ursaluna-bloodmoon') {
      p.baseStageSlug = 'ursaluna-bloodmoon';
      p.firstBreedableStageSlug = null;
      continue;
    }

    let cur = p.slug;
    const seen = new Set<string>([cur]);
    while (true) {
      const parent = parentOf.get(cur);
      if (parent && !seen.has(parent)) {
        seen.add(parent);
        cur = parent;
        continue;
      }
      // If non-Paldea evolved-only regional form has no parent edge, step to default species variety
      const curNode = pokeBySlug.get(cur);
      if (
        curNode &&
        curNode.isRegional &&
        curNode.region !== 'paldea' &&
        !curNode.requiresEverstoneForForm &&
        !curNode.isDefault &&
        defaultBySpecies.has(curNode.speciesSlug)
      ) {
        const defSlug = defaultBySpecies.get(curNode.speciesSlug)!.slug;
        if (!seen.has(defSlug)) {
          seen.add(defSlug);
          cur = defSlug;
          continue;
        }
      }
      break;
    }
    p.baseStageSlug = cur;

    // BFS from baseStageSlug for firstBreedableStageSlug
    const queue = [p.baseStageSlug];
    const visited = new Set<string>(queue);
    let firstBreedable: string | null = null;
    while (queue.length > 0) {
      const slug = queue.shift()!;
      const node = pokeBySlug.get(slug);
      if (node && node.canBreed) {
        firstBreedable = slug;
        break;
      }
      for (const child of (childrenOf.get(slug) ?? []).sort()) {
        if (!visited.has(child)) {
          visited.add(child);
          queue.push(child);
        }
      }
    }
    p.firstBreedableStageSlug = firstBreedable;
  }

  // 5. English aliases
  for (const p of graph.pokemon) {
    const baseName = defaultBySpecies.get(p.speciesSlug)?.name ?? p.name;
    p.aliases = buildAliases(p, baseName);
  }

  // 6. Deterministic sorting across all collections
  const bySlug = <T extends { slug: string }>(arr: T[]): T[] =>
    [...arr].sort((a, b) => a.slug.localeCompare(b.slug));

  const byFromTo = <T extends { from: string; to: string }>(arr: T[]): T[] =>
    [...arr].sort((a, b) =>
      a.from !== b.from ? a.from.localeCompare(b.from) : a.to.localeCompare(b.to)
    );

  const sortedHasAbility = [...graph.hasAbility].sort((a, b) => {
    if (a.from !== b.from) return a.from.localeCompare(b.from);
    if (a.props.slot !== b.props.slot) return a.props.slot - b.props.slot;
    return a.to.localeCompare(b.to);
  });

  return {
    generatedFromCommit: graph.generatedFromCommit,
    pokemon: bySlug(graph.pokemon),
    eggGroups: bySlug(graph.eggGroups),
    moves: bySlug(graph.moves),
    abilities: bySlug(graph.abilities),
    natures: bySlug(graph.natures),
    inEggGroup: byFromTo(inEggGroup),
    learnsMove: byFromTo(graph.learnsMove),
    hasAbility: sortedHasAbility,
    evolvesTo: byFromTo(evolvesTo),
  };
}
