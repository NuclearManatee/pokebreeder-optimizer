import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareCodeUnit, postprocessGraph, type RegionalOverridesFile } from './src/postprocess.ts';
import type { EvolvesToEdge, ExtractedGraph, PokemonNode } from './src/types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const overridesPath = join(here, 'overrides', 'regional-evolutions.json');

function makePokemon(slug: string, overrides: Partial<PokemonNode> = {}): PokemonNode {
  return {
    slug,
    speciesId: 1,
    speciesSlug: slug,
    name: slug,
    introducedInGen: 9,
    isDefault: true,
    isRegional: false,
    region: null,
    requiresEverstoneForForm: false,
    genderRate: 4,
    canBeMale: true,
    canBeFemale: true,
    isGenderless: false,
    isDitto: false,
    isBaby: false,
    isLegendary: false,
    isMythical: false,
    canBreed: true,
    hatchCycles: 20,
    baseStageSlug: slug,
    firstBreedableStageSlug: null,
    aliases: [],
    ...overrides,
  };
}

const LEVEL_UP_EDGE_PROPS = {
  trigger: 'level-up' as const,
  minLevel: null,
  item: null,
  requiresTrade: false,
  requiresStone: false,
  requiresItem: false,
  requiresFriendship: false,
  timeOfDay: null,
  genderRequired: null,
  conditionNote: null,
};

function makeGraph(
  pokemon: PokemonNode[],
  evolvesTo: Array<[string, string]> = []
): ExtractedGraph {
  const eggGroupSlugs = ['no-eggs', 'ditto', 'field'];
  return {
    generatedFromCommit: 'test-commit',
    pokemon,
    eggGroups: eggGroupSlugs.map((s) => ({ slug: s, name: s })),
    moves: [],
    abilities: [],
    natures: [],
    inEggGroup: pokemon.map((p) => ({ from: p.slug, to: p.canBreed ? 'field' : 'no-eggs' })),
    learnsMove: [],
    hasAbility: [],
    evolvesTo: evolvesTo.map(([from, to]): EvolvesToEdge => ({
      from,
      to,
      props: { ...LEVEL_UP_EDGE_PROPS },
    })),
  };
}

function postprocessFixture(graph: ExtractedGraph): ExtractedGraph {
  // postprocessGraph mutates its input; deep-clone so fixtures stay reusable.
  return postprocessGraph(structuredClone(graph), overridesPath);
}

describe('B01-F1 · firstBreedableStageSlug resolves per node own lineage/path', () => {
  it('resolves each Hitmon branch to itself, not the first slug-sorted breedable sibling', () => {
    const out = postprocessFixture(
      makeGraph(
        [
          makePokemon('tyrogue', { isBaby: true, canBreed: false, name: 'Tyrogue' }),
          makePokemon('hitmonlee', { speciesSlug: 'hitmonlee', name: 'Hitmonlee' }),
          makePokemon('hitmonchan', { speciesSlug: 'hitmonchan', name: 'Hitmonchan' }),
          makePokemon('hitmontop', { speciesSlug: 'hitmontop', name: 'Hitmontop' }),
        ],
        [
          ['tyrogue', 'hitmonlee'],
          ['tyrogue', 'hitmonchan'],
          ['tyrogue', 'hitmontop'],
        ]
      )
    );
    const bySlug = new Map(out.pokemon.map((p) => [p.slug, p]));

    expect(bySlug.get('tyrogue')!.baseStageSlug).toBe('tyrogue');
    expect(bySlug.get('hitmonlee')!.baseStageSlug).toBe('tyrogue');
    expect(bySlug.get('hitmonchan')!.baseStageSlug).toBe('tyrogue');
    expect(bySlug.get('hitmontop')!.baseStageSlug).toBe('tyrogue');

    expect(bySlug.get('hitmonlee')!.firstBreedableStageSlug).toBe('hitmonlee');
    expect(bySlug.get('hitmonchan')!.firstBreedableStageSlug).toBe('hitmonchan');
    expect(bySlug.get('hitmontop')!.firstBreedableStageSlug).toBe('hitmontop');

    // The branching baby itself falls back to a deterministic breedable descendant
    // that still shares its baseStageSlug (code-unit first: hitmonchan).
    expect(bySlug.get('tyrogue')!.firstBreedableStageSlug).toBe('hitmonchan');
  });

  it('resolves both Toxtricity natures branches to themselves', () => {
    const out = postprocessFixture(
      makeGraph(
        [
          makePokemon('toxel', { isBaby: true, canBreed: false, name: 'Toxel' }),
          makePokemon('toxtricity-amped', { speciesSlug: 'toxtricity', name: 'Toxtricity' }),
          makePokemon('toxtricity-low-key', {
            speciesSlug: 'toxtricity',
            isDefault: false,
            name: 'Toxtricity Low-Key',
          }),
        ],
        [
          ['toxel', 'toxtricity-amped'],
          ['toxel', 'toxtricity-low-key'],
        ]
      )
    );
    const bySlug = new Map(out.pokemon.map((p) => [p.slug, p]));

    expect(bySlug.get('toxel')!.baseStageSlug).toBe('toxel');
    expect(bySlug.get('toxtricity-amped')!.firstBreedableStageSlug).toBe('toxtricity-amped');
    expect(bySlug.get('toxtricity-low-key')!.firstBreedableStageSlug).toBe('toxtricity-low-key');
  });

  it('walks the regional-form default-variety hop: raichu-alola breeds via pikachu', () => {
    const out = postprocessFixture(
      makeGraph(
        [
          makePokemon('pichu', { isBaby: true, canBreed: false, name: 'Pichu' }),
          makePokemon('pikachu', { name: 'Pikachu' }),
          makePokemon('raichu', { name: 'Raichu' }),
          makePokemon('raichu-alola', {
            speciesSlug: 'raichu',
            isDefault: false,
            isRegional: true,
            region: 'alola',
            requiresEverstoneForForm: false,
            name: 'Raichu',
          }),
        ],
        [
          ['pichu', 'pikachu'],
          ['pikachu', 'raichu'],
        ]
      )
    );
    const bySlug = new Map(out.pokemon.map((p) => [p.slug, p]));

    expect(bySlug.get('raichu-alola')!.baseStageSlug).toBe('pichu');
    expect(bySlug.get('raichu-alola')!.firstBreedableStageSlug).toBe('pikachu');
    expect(bySlug.get('pikachu')!.firstBreedableStageSlug).toBe('pikachu');
  });

  it('keeps basculegion dimorphic branches rooted at the breedable basculin stage', () => {
    const out = postprocessFixture(
      makeGraph(
        [
          makePokemon('basculin-white-striped', {
            speciesSlug: 'basculin',
            isDefault: false,
            name: 'Basculin',
          }),
          makePokemon('basculegion-male', { speciesSlug: 'basculegion', name: 'Basculegion' }),
          makePokemon('basculegion-female', {
            speciesSlug: 'basculegion',
            isDefault: false,
            name: 'Basculegion',
          }),
        ],
        [
          ['basculin-white-striped', 'basculegion-male'],
          ['basculin-white-striped', 'basculegion-female'],
        ]
      )
    );
    const bySlug = new Map(out.pokemon.map((p) => [p.slug, p]));

    expect(bySlug.get('basculegion-male')!.baseStageSlug).toBe('basculin-white-striped');
    expect(bySlug.get('basculegion-female')!.baseStageSlug).toBe('basculin-white-striped');
    expect(bySlug.get('basculegion-male')!.firstBreedableStageSlug).toBe('basculin-white-striped');
    expect(bySlug.get('basculegion-female')!.firstBreedableStageSlug).toBe('basculin-white-striped');
  });

  it('returns null for a fully unbreedable line', () => {
    const out = postprocessFixture(
      makeGraph(
        [
          makePokemon('cosmoem-fixture', { isLegendary: false, canBreed: false }),
          makePokemon('solgaleo-fixture', { isLegendary: true, canBreed: false }),
        ],
        [['cosmoem-fixture', 'solgaleo-fixture']]
      )
    );
    const bySlug = new Map(out.pokemon.map((p) => [p.slug, p]));

    expect(bySlug.get('cosmoem-fixture')!.firstBreedableStageSlug).toBeNull();
    expect(bySlug.get('solgaleo-fixture')!.firstBreedableStageSlug).toBeNull();
  });

  it('resolves firstBreedableStageSlug along each node own ancestor path (F0.4 lineage invariant)', () => {
    const out = postprocessFixture(
      makeGraph(
        [
          makePokemon('a-baby', { isBaby: true, canBreed: false }),
          makePokemon('b-mid', { speciesSlug: 'b-species' }),
          makePokemon('b-mid-branch-a', { speciesSlug: 'b-species', isDefault: false }),
          makePokemon('b-mid-branch-b', { speciesSlug: 'b-species', isDefault: false }),
        ],
        [
          ['a-baby', 'b-mid'],
          ['b-mid', 'b-mid-branch-a'],
          ['b-mid', 'b-mid-branch-b'],
        ]
      )
    );
    const bySlug = new Map(out.pokemon.map((p) => [p.slug, p]));

    // The first breedable stage on each node's own path wins.
    expect(bySlug.get('a-baby')!.firstBreedableStageSlug).toBe('b-mid');
    expect(bySlug.get('b-mid')!.firstBreedableStageSlug).toBe('b-mid');
    expect(bySlug.get('b-mid-branch-a')!.firstBreedableStageSlug).toBe('b-mid');
    expect(bySlug.get('b-mid-branch-b')!.firstBreedableStageSlug).toBe('b-mid');

    for (const p of out.pokemon) {
      const breedable = p.firstBreedableStageSlug;
      if (breedable !== null) {
        const target = out.pokemon.find((x) => x.slug === breedable);
        expect(target, `${p.slug}: firstBreedableStageSlug must reference a known node`).toBeDefined();
        expect(target!.canBreed, `${p.slug}: firstBreedableStageSlug must be breedable`).toBe(true);
        expect(
          target!.baseStageSlug,
          `${p.slug}: firstBreedableStageSlug must share the base stage`
        ).toBe(p.baseStageSlug);
      }
    }
  });
});

describe('B01-F2 · tandemaus -> maushold-family-of-three override & same-species sibling families', () => {
  it('adds the rare Family of Three branch from the curated overrides file', () => {
    const overrides = JSON.parse(readFileSync(overridesPath, 'utf8')) as RegionalOverridesFile;
    const edge = overrides.evolutionEdges.find(
      (e) => e.from === 'tandemaus' && e.to === 'maushold-family-of-three'
    );
    expect(edge, 'override tandemaus -> maushold-family-of-three must exist').toBeDefined();
    expect(edge!.trigger).toBe('level-up');
    expect(edge!.minLevel).toBe(25);
    expect(edge!.conditionNote).toContain('Family of Three');
  });

  it('derives maushold-family-of-three from the tandemaus base shared with family-of-four', () => {
    const out = postprocessFixture(
      makeGraph(
        [
          makePokemon('tandemaus', {
            isGenderless: true,
            genderRate: -1,
            canBeMale: false,
            canBeFemale: false,
            name: 'Tandemaus',
          }),
          makePokemon('maushold-family-of-four', { speciesSlug: 'maushold', name: 'Maushold' }),
          makePokemon('maushold-family-of-three', {
            speciesSlug: 'maushold',
            isDefault: false,
            name: 'Maushold',
          }),
        ],
        [['tandemaus', 'maushold-family-of-four']]
      )
    );
    const bySlug = new Map(out.pokemon.map((p) => [p.slug, p]));

    expect(bySlug.get('maushold-family-of-three')!.baseStageSlug).toBe('tandemaus');
    expect(bySlug.get('maushold-family-of-four')!.baseStageSlug).toBe('tandemaus');
    expect(bySlug.get('maushold-family-of-three')!.firstBreedableStageSlug).toBe('tandemaus');
    expect(bySlug.get('maushold-family-of-four')!.firstBreedableStageSlug).toBe('tandemaus');

    const edge = out.evolvesTo.find(
      (e) => e.from === 'tandemaus' && e.to === 'maushold-family-of-three'
    );
    expect(edge, 'merged graph must contain the Family of Three evolution edge').toBeDefined();
    expect(edge!.props.minLevel).toBe(25);
  });
});

describe('B01-F3 · locale-independent code-unit ordering', () => {
  it('compares by UTF-16 code units, not locale collation', () => {
    expect(compareCodeUnit('porygon', 'porygon2')).toBe(-1);
    // '-' (0x2D) sorts before '2' (0x32) in code-unit order, unlike ICU localeCompare.
    expect(compareCodeUnit('porygon-z', 'porygon2')).toBe(-1);
    expect(compareCodeUnit('porygon2', 'porygon-z')).toBe(1);
    expect(compareCodeUnit('same', 'same')).toBe(0);
    // Uppercase letters sort before lowercase in code-unit order.
    expect(compareCodeUnit('Z', 'a')).toBe(-1);
    // Accented characters sort after unaccented ASCII.
    expect(compareCodeUnit('é', 'z')).toBe(1);
  });

  it('sorts collections in code-unit order (bulbasaur < porygon < porygon-z < porygon2)', () => {
    const out = postprocessFixture(
      makeGraph(
        [
          makePokemon('porygon-z', { speciesSlug: 'porygon', name: 'Porygon-Z' }),
          makePokemon('porygon2', { speciesSlug: 'porygon', name: 'Porygon2' }),
          makePokemon('porygon', { name: 'Porygon' }),
          makePokemon('bulbasaur', { name: 'Bulbasaur' }),
        ],
        [
          ['porygon', 'porygon-z'],
          ['porygon', 'porygon2'],
        ]
      )
    );

    expect(out.pokemon.map((p) => p.slug)).toEqual([
      'bulbasaur',
      'porygon',
      'porygon-z',
      'porygon2',
    ]);
    expect(out.evolvesTo.map((e) => `${e.from}->${e.to}`)).toEqual([
      'porygon->porygon-z',
      'porygon->porygon2',
    ]);
  });

  it('produces byte-identical output across repeated runs', () => {
    const graph = makeGraph(
      [
        makePokemon('a-baby', { isBaby: true, canBreed: false }),
        makePokemon('b-mid', { speciesSlug: 'b-species' }),
        makePokemon('b-mid-branch-a', { speciesSlug: 'b-species', isDefault: false }),
      ],
      [
        ['a-baby', 'b-mid'],
        ['b-mid', 'b-mid-branch-a'],
      ]
    );
    const first = postprocessGraph(structuredClone(graph), overridesPath);
    const second = postprocessGraph(structuredClone(graph), overridesPath);

    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });
});

describe('B01-F5 · Galarian legendary birds are flagged regional', () => {
  it('marks articuno-galar, moltres-galar and zapdos-galar as Galar regionals', () => {
    const overrides = JSON.parse(readFileSync(overridesPath, 'utf8')) as RegionalOverridesFile;
    for (const slug of ['articuno-galar', 'moltres-galar', 'zapdos-galar']) {
      const flag = overrides.formFlags.find((f) => f.slug === slug);
      expect(flag, `formFlags entry for ${slug} must exist`).toBeDefined();
      expect(flag!.isRegional).toBe(true);
      expect(flag!.region).toBe('galar');
      // The legendary birds are not breedable, so an Everstone rule is not applicable.
      expect(flag!.requiresEverstoneForForm).toBe(false);
    }
  });

  it('applies the Galarian bird flags and regional aliases during postprocess', () => {
    const out = postprocessFixture(
      makeGraph([
        makePokemon('articuno', { isLegendary: true, canBreed: false, name: 'Articuno' }),
        makePokemon('articuno-galar', {
          speciesSlug: 'articuno',
          isDefault: false,
          isLegendary: true,
          canBreed: false,
          name: 'Articuno',
        }),
        makePokemon('moltres', { isLegendary: true, canBreed: false, name: 'Moltres' }),
        makePokemon('moltres-galar', {
          speciesSlug: 'moltres',
          isDefault: false,
          isLegendary: true,
          canBreed: false,
          name: 'Moltres',
        }),
        makePokemon('zapdos', { isLegendary: true, canBreed: false, name: 'Zapdos' }),
        makePokemon('zapdos-galar', {
          speciesSlug: 'zapdos',
          isDefault: false,
          isLegendary: true,
          canBreed: false,
          name: 'Zapdos',
        }),
      ])
    );
    const bySlug = new Map(out.pokemon.map((p) => [p.slug, p]));

    for (const [slug, alias] of [
      ['articuno-galar', 'Galarian Articuno'],
      ['moltres-galar', 'Galarian Moltres'],
      ['zapdos-galar', 'Galarian Zapdos'],
    ] as const) {
      const p = bySlug.get(slug)!;
      expect(p.isRegional, `${slug}: isRegional`).toBe(true);
      expect(p.region, `${slug}: region`).toBe('galar');
      expect(p.requiresEverstoneForForm, `${slug}: requiresEverstoneForForm`).toBe(false);
      expect(p.aliases, `${slug}: aliases`).toContain(alias);
      expect(p.firstBreedableStageSlug, `${slug}: unbreedable line`).toBeNull();
    }
  });
});
