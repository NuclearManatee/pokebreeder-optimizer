import type { GraphRunner } from '../contracts/seed.js';
import type { EvolutionEdgeInfo, PokemonSnapshot } from '../contracts/solver-types.js';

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

export const MOCK_POKEMON: Record<string, PokemonSnapshot> = {
  squirtle: mon({ slug: 'squirtle', speciesId: 7, name: 'Squirtle', genderRate: 1 }),
  charmander: mon({ slug: 'charmander', speciesId: 4, name: 'Charmander', genderRate: 1 }),
  charizard: mon({ slug: 'charizard', speciesId: 6, name: 'Charizard', genderRate: 1, baseStageSlug: 'charmander', firstBreedableStageSlug: 'charmander' }),
  horsea: mon({ slug: 'horsea', speciesId: 116, name: 'Horsea' }),
  axew: mon({ slug: 'axew', speciesId: 610, name: 'Axew' }),
  eevee: mon({ slug: 'eevee', speciesId: 133, name: 'Eevee', genderRate: 1, hatchCycles: 35 }),
  espeon: mon({ slug: 'espeon', speciesId: 196, name: 'Espeon', genderRate: 1, hatchCycles: 35, baseStageSlug: 'eevee', firstBreedableStageSlug: 'eevee' }),
  sylveon: mon({ slug: 'sylveon', speciesId: 700, name: 'Sylveon', genderRate: 1, hatchCycles: 35, baseStageSlug: 'eevee', firstBreedableStageSlug: 'eevee' }),
  pichu: mon({ slug: 'pichu', speciesId: 172, name: 'Pichu', isBaby: true, canBreed: false, hatchCycles: 10, baseStageSlug: 'pichu', firstBreedableStageSlug: 'pikachu' }),
  pikachu: mon({ slug: 'pikachu', speciesId: 25, name: 'Pikachu', hatchCycles: 10, baseStageSlug: 'pichu', firstBreedableStageSlug: 'pikachu' }),
  raichu: mon({ slug: 'raichu', speciesId: 26, name: 'Raichu', hatchCycles: 10, baseStageSlug: 'pichu', firstBreedableStageSlug: 'pikachu' }),
  'vulpix-alola': mon({ slug: 'vulpix-alola', speciesId: 37, name: 'Alolan Vulpix', genderRate: 6, isRegional: true, region: 'alola', requiresEverstoneForForm: true }),
  'ninetales-alola': mon({ slug: 'ninetales-alola', speciesId: 38, name: 'Alolan Ninetales', genderRate: 6, isRegional: true, region: 'alola', requiresEverstoneForForm: true, baseStageSlug: 'vulpix-alola', firstBreedableStageSlug: 'vulpix-alola' }),
  'wooper-paldea': mon({ slug: 'wooper-paldea', speciesId: 194, name: 'Paldean Wooper', isRegional: true, region: 'paldea', requiresEverstoneForForm: false }),
  ditto: mon({ slug: 'ditto', speciesId: 132, name: 'Ditto', isDitto: true, isGenderless: true, canBeMale: false, canBeFemale: false, genderRate: -1 }),
  scyther: mon({ slug: 'scyther', speciesId: 123, name: 'Scyther', hatchCycles: 25 }),
  scizor: mon({ slug: 'scizor', speciesId: 212, name: 'Scizor', hatchCycles: 25, baseStageSlug: 'scyther', firstBreedableStageSlug: 'scyther' }),
  kleavor: mon({ slug: 'kleavor', speciesId: 900, name: 'Kleavor', hatchCycles: 25, baseStageSlug: 'scyther', firstBreedableStageSlug: 'scyther' }),
  fletchling: mon({ slug: 'fletchling', speciesId: 661, name: 'Fletchling', hatchCycles: 15 }),
  fletchinder: mon({ slug: 'fletchinder', speciesId: 662, name: 'Fletchinder', hatchCycles: 15, baseStageSlug: 'fletchling', firstBreedableStageSlug: 'fletchling' }),
  scorbunny: mon({ slug: 'scorbunny', speciesId: 813, name: 'Scorbunny', genderRate: 1 }),
  gengar: mon({ slug: 'gengar', speciesId: 94, name: 'Gengar', baseStageSlug: 'gastly', firstBreedableStageSlug: 'gastly' }),
  'indeedee-female': mon({ slug: 'indeedee-female', speciesId: 876, name: 'Female Indeedee', genderRate: 8, canBeMale: false, canBeFemale: true, hatchCycles: 40 }),
  'ursaluna-bloodmoon': mon({ slug: 'ursaluna-bloodmoon', speciesId: 901, name: 'Bloodmoon Ursaluna', genderRate: 0, canBeMale: true, canBeFemale: false, canBreed: false }),
};

export const MOCK_EVOLUTIONS: EvolutionEdgeInfo[] = [
  {
    from: 'pichu',
    fromName: 'Pichu',
    to: 'pikachu',
    toName: 'Pikachu',
    trigger: 'level-up',
    minLevel: null,
    item: null,
    requiresTrade: false,
    requiresStone: false,
    requiresItem: false,
    requiresFriendship: true,
    timeOfDay: null,
    genderRequired: null,
    conditionNote: null,
  },
  {
    from: 'eevee',
    fromName: 'Eevee',
    to: 'espeon',
    toName: 'Espeon',
    trigger: 'level-up',
    minLevel: null,
    item: null,
    requiresTrade: false,
    requiresStone: false,
    requiresItem: false,
    requiresFriendship: true,
    timeOfDay: 'day',
    genderRequired: null,
    conditionNote: null,
  },
  {
    from: 'eevee',
    fromName: 'Eevee',
    to: 'sylveon',
    toName: 'Sylveon',
    trigger: 'level-up',
    minLevel: null,
    item: null,
    requiresTrade: false,
    requiresStone: false,
    requiresItem: false,
    requiresFriendship: true,
    timeOfDay: null,
    genderRequired: null,
    conditionNote: 'Know a Fairy-type move with high friendship',
  },
  {
    from: 'scyther',
    fromName: 'Scyther',
    to: 'scizor',
    toName: 'Scizor',
    trigger: 'trade',
    minLevel: null,
    item: 'metal-coat',
    requiresTrade: true,
    requiresStone: false,
    requiresItem: true,
    requiresFriendship: false,
    timeOfDay: null,
    genderRequired: null,
    conditionNote: null,
  },
  {
    from: 'scyther',
    fromName: 'Scyther',
    to: 'kleavor',
    toName: 'Kleavor',
    trigger: 'use-item',
    minLevel: null,
    item: 'black-augurite',
    requiresTrade: false,
    requiresStone: false,
    requiresItem: true,
    requiresFriendship: false,
    timeOfDay: null,
    genderRequired: null,
    conditionNote: null,
  },
  {
    from: 'vulpix-alola',
    fromName: 'Alolan Vulpix',
    to: 'ninetales-alola',
    toName: 'Alolan Ninetales',
    trigger: 'use-item',
    minLevel: null,
    item: 'ice-stone',
    requiresTrade: false,
    requiresStone: true,
    requiresItem: true,
    requiresFriendship: false,
    timeOfDay: null,
    genderRequired: null,
    conditionNote: null,
  },
  {
    from: 'fletchling',
    fromName: 'Fletchling',
    to: 'fletchinder',
    toName: 'Fletchinder',
    trigger: 'level-up',
    minLevel: 17,
    item: null,
    requiresTrade: false,
    requiresStone: false,
    requiresItem: false,
    requiresFriendship: false,
    timeOfDay: null,
    genderRequired: null,
    conditionNote: null,
  },
];

export const MOCK_NATURES = [
  { slug: 'adamant', name: 'Adamant', increasedStat: 'attack', decreasedStat: 'special-attack', isNeutral: false },
  { slug: 'jolly', name: 'Jolly', increasedStat: 'speed', decreasedStat: 'special-attack', isNeutral: false },
  { slug: 'modest', name: 'Modest', increasedStat: 'special-attack', decreasedStat: 'attack', isNeutral: false },
  { slug: 'timid', name: 'Timid', increasedStat: 'speed', decreasedStat: 'attack', isNeutral: false },
  { slug: 'bashful', name: 'Bashful', increasedStat: null, decreasedStat: null, isNeutral: true },
];

export const MOCK_EGG_GROUPS: Record<string, Array<{ slug: string; name: string }>> = {
  squirtle: [
    { slug: 'monster', name: 'Monster' },
    { slug: 'water1', name: 'Water 1' },
  ],
  horsea: [
    { slug: 'water1', name: 'Water 1' },
    { slug: 'dragon', name: 'Dragon' },
  ],
  axew: [
    { slug: 'monster', name: 'Monster' },
    { slug: 'dragon', name: 'Dragon' },
  ],
  pikachu: [
    { slug: 'ground', name: 'Field' },
    { slug: 'fairy', name: 'Fairy' },
  ],
  'vulpix-alola': [{ slug: 'ground', name: 'Field' }],
  'wooper-paldea': [
    { slug: 'water1', name: 'Water 1' },
    { slug: 'ground', name: 'Field' },
  ],
  'indeedee-female': [{ slug: 'fairy', name: 'Fairy' }],
  ditto: [{ slug: 'ditto', name: 'Ditto' }],
};

/**
 * Deterministic in-memory GraphRunner answering compiled B02 Cypher templates
 * over the ~20 Gen 9 showcase fixtures.
 */
export function createMockGraphRunner(): GraphRunner {
  return {
    async query<T = Record<string, unknown>>(
      cypher: string,
      params: Record<string, unknown> = {}
    ): Promise<T[]> {
      if (cypher.includes('ex.baseStageSlug AS baseStageSlug')) {
        const input = (params.excludedInput as string[]) ?? [];
        return input.map((s) => ({
          baseStageSlug: MOCK_POKEMON[s]?.baseStageSlug ?? s,
        })) as T[];
      }

      if (cypher.includes('MATCH (n:Nature { slug: $nature })')) {
        return MOCK_NATURES.filter((n) => n.slug === params.nature) as T[];
      }

      if (cypher.includes('MATCH (n:Nature)')) {
        return MOCK_NATURES.filter((n) => {
          if (params.natureUp && n.increasedStat !== params.natureUp) return false;
          if (params.natureDown && n.decreasedStat !== params.natureDown) return false;
          return true;
        }) as T[];
      }

      if (cypher.includes('isHatchBooster: true') && cypher.includes('abilitySlug')) {
        return [
          {
            pokemon: MOCK_POKEMON.fletchinder,
            abilitySlug: 'flame-body',
            abilityName: 'Flame Body',
            isHidden: false,
          },
        ] as T[];
      }

      if (cypher.includes('hatch_booster_evolutions') || cypher.includes('HAS_ABILITY]->(:Ability { isHatchBooster: true })')) {
        return [
          {
            baseSlug: 'fletchling',
            edge1: MOCK_EVOLUTIONS.find((e) => e.from === 'fletchling' && e.to === 'fletchinder') ?? null,
            edge2: null,
          },
        ] as T[];
      }

      if (cypher.includes('groupASlug')) {
        const gA = String(params.groupA);
        const gB = String(params.groupB);
        const out: Record<string, unknown>[] = [];
        for (const [slug, groups] of Object.entries(MOCK_EGG_GROUPS)) {
          const mA = groups.find((g) => g.slug === gA);
          const mB = groups.find((g) => g.slug === gB);
          const p = MOCK_POKEMON[slug];
          if (p && p.canBreed && mA && mB) {
            out.push({
              pokemon: p,
              groupASlug: mA.slug,
              groupAName: mA.name,
              groupBSlug: mB.slug,
              groupBName: mB.name,
            });
          }
        }
        return out as T[];
      }

      if (cypher.includes('AS pathNodes')) {
        const from = params.fromPokemon as string | undefined;
        const to = params.toPokemon as string | undefined;
        const edges = MOCK_EVOLUTIONS.filter((e) => {
          if (cypher.includes('requiresTrade = false') && e.requiresTrade) return false;
          if (cypher.includes('requiresItem = false') && e.requiresItem) return false;
          if (from && e.from !== from) return false;
          if (to && e.to !== to) return false;
          return true;
        });
        if (!cypher.includes('n2') && !cypher.includes('n3')) {
          return edges.map((e) => ({
            pathNodes: [MOCK_POKEMON[e.from], MOCK_POKEMON[e.to]],
            pathEdges: [e],
          })) as T[];
        }
        return [] as T[];
      }

      if (cypher.includes('AS partner')) {
        const t = MOCK_POKEMON[String(params.target)];
        const p = MOCK_POKEMON[String(params.partner)];
        if (!t || !p) return [];
        const tb = MOCK_POKEMON[t.firstBreedableStageSlug ?? t.slug] ?? t;
        const pb = MOCK_POKEMON[p.firstBreedableStageSlug ?? p.slug] ?? p;
        const tGroups = MOCK_EGG_GROUPS[tb.slug] ?? [];
        const pGroups = MOCK_EGG_GROUPS[pb.slug] ?? [];
        const shared = tGroups.filter((g) => g.slug !== 'ditto' && pGroups.some((pg) => pg.slug === g.slug));
        if (shared.length === 0) {
          return [{ target: t, partner: p, targetBreedable: tb, partnerBreedable: pb, sharedGroupSlug: null, sharedGroupName: null }] as T[];
        }
        return shared.map((g) => ({
          target: t,
          partner: p,
          targetBreedable: tb,
          partnerBreedable: pb,
          sharedGroupSlug: g.slug,
          sharedGroupName: g.name,
        })) as T[];
      }

      if (cypher.includes('AS eggGroupSlug')) {
        const t = MOCK_POKEMON[String(params.target)];
        if (!t) return [];
        const base = MOCK_POKEMON[t.baseStageSlug] ?? t;
        const breed = t.firstBreedableStageSlug ? MOCK_POKEMON[t.firstBreedableStageSlug] ?? t : null;
        const egs = MOCK_EGG_GROUPS[breed?.slug ?? t.slug] ?? [{ slug: 'ground', name: 'Field' }];
        return egs.map((eg) => ({
          target: t,
          basePokemon: base,
          breedablePokemon: breed,
          eggGroupSlug: eg.slug,
          eggGroupName: eg.name,
        })) as T[];
      }

      if (cypher.includes('HAS_ABILITY')) {
        const target = String(params.target);
        if (target === 'gengar') {
          return [{ slug: 'cursed-body', name: 'Cursed Body', slot: 1, isHidden: false }] as T[];
        }
        if (target === 'scorbunny') {
          return [
            { slug: 'blaze', name: 'Blaze', slot: 1, isHidden: false },
            { slug: 'libero', name: 'Libero', slot: 3, isHidden: true },
          ] as T[];
        }
        return [
          { slug: 'torrent', name: 'Torrent', slot: 1, isHidden: false },
          { slug: 'rain-dish', name: 'Rain Dish', slot: 3, isHidden: true },
        ] as T[];
      }

      if (cypher.includes('AS baseIsEggMove')) {
        const target = String(params.target);
        const move = String(params.move);
        if (move === 'volt-tackle' && (target === 'pichu' || target === 'pikachu' || target === 'raichu')) {
          return [
            {
              moveSlug: 'volt-tackle',
              moveName: 'Volt Tackle',
              baseIsEggMove: true,
              baseCanBeDirectDonor: false,
              baseBestDirectMethod: null,
              baseLearnLevel: null,
              baseMirrorHerbTransferable: false,
              baseSpecialItem: 'light-ball',
            },
          ] as T[];
        }
        if ((move === 'dragon-dance' || move === 'aqua-jet') && target === 'squirtle') {
          return [
            {
              moveSlug: move,
              moveName: move === 'aqua-jet' ? 'Aqua Jet' : 'Dragon Dance',
              baseIsEggMove: true,
              baseCanBeDirectDonor: false,
              baseBestDirectMethod: null,
              baseLearnLevel: null,
              baseMirrorHerbTransferable: true,
              baseSpecialItem: null,
            },
          ] as T[];
        }
        if (move === 'belly-drum' && target === 'charmander') {
          return [
            {
              moveSlug: 'belly-drum',
              moveName: 'Belly Drum',
              baseIsEggMove: true,
              baseCanBeDirectDonor: false,
              baseBestDirectMethod: null,
              baseLearnLevel: null,
              baseMirrorHerbTransferable: true,
              baseSpecialItem: null,
            },
          ] as T[];
        }
        if (move === 'moonblast' && target === 'vulpix-alola') {
          return [
            {
              moveSlug: 'moonblast',
              moveName: 'Moonblast',
              baseIsEggMove: true,
              baseCanBeDirectDonor: false,
              baseBestDirectMethod: null,
              baseLearnLevel: null,
              baseMirrorHerbTransferable: true,
              baseSpecialItem: null,
            },
          ] as T[];
        }
        return [{ moveSlug: move, moveName: move, baseIsEggMove: false, baseCanBeDirectDonor: false, baseMirrorHerbTransferable: false, baseSpecialItem: null }] as T[];
      }

      if (cypher.includes('AND d.slug <> t.baseStageSlug AND d.slug <> t.slug')) {
        if (params.move === 'dragon-dance' || params.move === 'aqua-jet') {
          return [
            {
              donor: MOCK_POKEMON.horsea,
              bestDirectMethod: 'level-up',
              learnLevel: 30,
              specialItem: null,
            },
          ] as T[];
        }
        return [] as T[];
      }

      if (cypher.includes('AS eg1Slug') && !cypher.includes('AS bridge1')) {
        if (params.target === 'squirtle' && (params.move === 'dragon-dance' || params.move === 'aqua-jet')) {
          return [
            {
              donor: MOCK_POKEMON.horsea,
              bestDirectMethod: 'level-up',
              learnLevel: 30,
              specialItem: null,
              eg1Slug: 'water1',
              eg1Name: 'Water 1',
            },
          ] as T[];
        }
        if (params.target === 'vulpix-alola' && params.move === 'moonblast') {
          return [
            {
              donor: MOCK_POKEMON.sylveon,
              bestDirectMethod: 'level-up',
              learnLevel: 50,
              specialItem: null,
              eg1Slug: 'ground',
              eg1Name: 'Field',
            },
          ] as T[];
        }
        return [] as T[];
      }

      if (cypher.includes('AS bridge1') && !cypher.includes('AS bridge2')) {
        if (params.target === 'squirtle' && (params.move === 'dragon-dance' || params.move === 'aqua-jet')) {
          return [
            {
              bridge1: MOCK_POKEMON.horsea,
              donor: MOCK_POKEMON.axew,
              bestDirectMethod: 'level-up',
              learnLevel: 36,
              specialItem: null,
              eg1Slug: 'water1',
              eg1Name: 'Water 1',
              eg2Slug: 'dragon',
              eg2Name: 'Dragon',
            },
          ] as T[];
        }
        if (params.target === 'charmander' && params.move === 'belly-drum') {
          return [
            {
              bridge1: MOCK_POKEMON.squirtle,
              donor: MOCK_POKEMON.horsea,
              bestDirectMethod: 'level-up',
              learnLevel: 25,
              specialItem: null,
              eg1Slug: 'monster',
              eg1Name: 'Monster',
              eg2Slug: 'water1',
              eg2Name: 'Water 1',
            },
          ] as T[];
        }
        return [] as T[];
      }

      if (cypher.includes('RETURN {') && cypher.includes('AS edge')) {
        return MOCK_EVOLUTIONS.map((edge) => ({ edge })) as T[];
      }

      return [] as T[];
    },
  };
}
