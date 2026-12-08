import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { PokeApiValidator, PokéApiResourceKind } from './schema-validator.ts';
import type {
  AbilityNode,
  EggGroupNode,
  EvolvesToEdge,
  ExtractedGraph,
  HasAbilityEdge,
  InEggGroupEdge,
  LearnsMoveEdge,
  MoveNode,
  NatureNode,
  PokemonNode,
} from './types.ts';

const EXCLUDED_SUFFIXES = [
  '-gmax',
  '-totem',
  '-cap',
  '-cosplay',
  '-starter',
  '-eternamax',
  '-terastal',
  '-stellar',
  '-busted',
  '-zen',
  '-school',
  '-meteor',
  '-ash',
  '-build',
  '-mode',
];

const CANONICAL_EGG_GROUP_NAMES: Record<string, string> = {
  monster: 'Monster',
  water1: 'Water 1',
  bug: 'Bug',
  flying: 'Flying',
  ground: 'Field',
  fairy: 'Fairy',
  plant: 'Grass',
  humanshape: 'Human-Like',
  water3: 'Water 3',
  mineral: 'Mineral',
  indeterminate: 'Amorphous',
  water2: 'Water 2',
  ditto: 'Ditto',
  dragon: 'Dragon',
  'no-eggs': 'Undiscovered',
};

const HATCH_BOOSTER_ABILITIES = new Set(['flame-body', 'magma-armor', 'steam-engine']);
const ALLOWED_LEARN_METHODS = new Set(['level-up', 'machine', 'tutor', 'egg']);
const EVOLUTION_STONES = new Set([
  'fire-stone',
  'water-stone',
  'thunder-stone',
  'leaf-stone',
  'moon-stone',
  'sun-stone',
  'shiny-stone',
  'dusk-stone',
  'dawn-stone',
  'ice-stone',
]);

interface NamedRef {
  name: string;
  url: string;
}

interface LocalizedName {
  language: NamedRef;
  name: string;
}

function idFromUrl(url: string): string {
  const m = url.match(/\/([^/]+)\/?$/);
  if (!m || !m[1]) {
    throw new Error(`Cannot extract ID from PokéAPI URL: ${url}`);
  }
  return m[1];
}

function titleCaseSlug(slug: string): string {
  return slug
    .split('-')
    .map((p) => (p.length > 0 ? p[0]!.toUpperCase() + p.slice(1) : p))
    .join(' ');
}

function pickEnglishName(names: LocalizedName[] | undefined, fallbackSlug: string): string {
  const en = names?.find((n) => n.language?.name === 'en')?.name;
  return en && en.trim().length > 0 ? en.trim() : titleCaseSlug(fallbackSlug);
}

function listNumericDirs(dir: string): string[] {
  return readdirSync(dir)
    .filter((entry) => /^\d+$/.test(entry))
    .sort((a, b) => Number(a) - Number(b));
}

function readValidated<T>(
  apiRoot: string,
  validator: PokeApiValidator,
  kind: PokéApiResourceKind,
  id: string
): T {
  const filePath = join(apiRoot, kind, id, 'index.json');
  const raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
  validator.validate(kind, raw, filePath);
  return raw as T;
}

interface RawEggGroup {
  name: string;
  names: LocalizedName[];
}

interface RawNature {
  name: string;
  names: LocalizedName[];
  increased_stat: NamedRef | null;
  decreased_stat: NamedRef | null;
}

interface RawPokemonForm {
  name: string;
  is_battle_only: boolean;
  is_mega: boolean;
  names: LocalizedName[];
  form_names: LocalizedName[];
}

interface RawPokemonSpecies {
  id: number;
  name: string;
  names: LocalizedName[];
  generation: NamedRef;
  gender_rate: number;
  is_baby: boolean;
  is_legendary: boolean;
  is_mythical: boolean;
  hatch_counter: number | null;
  egg_groups: NamedRef[];
  evolution_chain: { url: string } | null;
  varieties: Array<{
    is_default: boolean;
    pokemon: NamedRef;
  }>;
}

interface RawPokemon {
  id: number;
  name: string;
  is_default: boolean;
  abilities: Array<{
    ability: NamedRef;
    is_hidden: boolean;
    slot: number;
  }>;
  forms: NamedRef[];
  moves: Array<{
    move: NamedRef;
    version_group_details: Array<{
      level_learned_at: number;
      move_learn_method: NamedRef;
      version_group: NamedRef;
    }>;
  }>;
}

interface RawMove {
  name: string;
  names: LocalizedName[];
  type: NamedRef;
  damage_class: NamedRef;
  power: number | null;
}

interface RawAbility {
  name: string;
  names: LocalizedName[];
}

interface RawEvolutionDetail {
  trigger: NamedRef | null;
  min_level: number | null;
  item: NamedRef | null;
  held_item: NamedRef | null;
  known_move: NamedRef | null;
  known_move_type: NamedRef | null;
  party_species: NamedRef | null;
  party_type: NamedRef | null;
  location: NamedRef | null;
  min_happiness: number | null;
  min_affection: number | null;
  min_beauty: number | null;
  time_of_day: string;
  gender: number | null;
  relative_physical_stats: number | null;
  needs_overworld_rain: boolean;
  turn_upside_down: boolean;
  needs_multiplayer: boolean;
}

interface RawChainLink {
  species: NamedRef;
  evolution_details: RawEvolutionDetail[];
  evolves_to: RawChainLink[];
}

interface RawEvolutionChain {
  id: number;
  chain: RawChainLink;
}

function hasExcludedSuffix(slug: string): boolean {
  return EXCLUDED_SUFFIXES.some((suffix) => slug.endsWith(suffix));
}

function formatPokeSlugDisplay(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

function buildEvolutionConditionNote(detail: RawEvolutionDetail | undefined): string | null {
  if (!detail) return null;
  const parts: string[] = [];
  if (detail.known_move?.name) {
    parts.push(`level up knowing ${formatPokeSlugDisplay(detail.known_move.name)}`);
  }
  if (detail.known_move_type?.name) {
    parts.push(`knowing a ${formatPokeSlugDisplay(detail.known_move_type.name)}-type move`);
  }
  if (detail.party_species?.name) {
    parts.push(`with ${formatPokeSlugDisplay(detail.party_species.name)} in party`);
  }
  if (detail.party_type?.name) {
    parts.push(`with a ${formatPokeSlugDisplay(detail.party_type.name)}-type Pokemon in party`);
  }
  if (detail.needs_overworld_rain) {
    parts.push('while raining in overworld');
  }
  if (detail.turn_upside_down) {
    parts.push('hold console upside down');
  }
  if (detail.relative_physical_stats === 1) {
    parts.push('Attack > Defense');
  } else if (detail.relative_physical_stats === -1) {
    parts.push('Attack < Defense');
  } else if (detail.relative_physical_stats === 0) {
    parts.push('Attack == Defense');
  }
  if (detail.needs_multiplayer) {
    parts.push('in Union Circle multiplayer');
  }
  if (detail.location?.name) {
    parts.push(`at ${formatPokeSlugDisplay(detail.location.name)}`);
  }
  return parts.length > 0 ? parts.join('; ') : null;
}

function pickPrimaryEvolutionDetail(
  details: RawEvolutionDetail[],
  toSlug: string
): RawEvolutionDetail | undefined {
  if (details.length <= 1) return details[0];
  // In SV there are no Contest Beauty stats; Feebas -> Milotic requires trading with Prism Scale.
  if (toSlug === 'milotic') {
    return details.find((d) => d.trigger?.name === 'trade' && d.held_item) ?? details[0];
  }
  return (
    details.find((d) => d.known_move || d.known_move_type || d.item || d.held_item) ??
    details[0]
  );
}

function mapTrigger(name: string | undefined): 'level-up' | 'trade' | 'use-item' | 'other' {
  if (name === 'level-up' || name === 'trade' || name === 'use-item') {
    return name;
  }
  return 'other';
}

function mapTimeOfDay(val: string | undefined): 'day' | 'night' | 'dusk' | null {
  if (val === 'day' || val === 'night' || val === 'dusk') {
    return val;
  }
  return null;
}

function mapGenderRequired(gender: number | null | undefined): 'male' | 'female' | null {
  if (gender === 1) return 'female';
  if (gender === 2) return 'male';
  return null;
}

/**
 * Extracts Strict Gen 9 (`scarlet-violet`) English-only nodes and edges from
 * the pinned `vendor/pokeapi-api-data` checkout, validating every consumed file
 * against its PokéAPI JSON Schema.
 */
export function extractStrictSvGraph(
  apiRoot: string,
  validator: PokeApiValidator,
  generatedFromCommit: string
): ExtractedGraph {
  const eggGroups: EggGroupNode[] = [];
  for (const id of listNumericDirs(join(apiRoot, 'egg-group'))) {
    const eg = readValidated<RawEggGroup>(apiRoot, validator, 'egg-group', id);
    const canonicalName = CANONICAL_EGG_GROUP_NAMES[eg.name];
    if (!canonicalName) {
      throw new Error(`Unexpected EggGroup slug "${eg.name}" not in canonical 15-group map.`);
    }
    eggGroups.push({ slug: eg.name, name: canonicalName });
  }

  const natures: NatureNode[] = [];
  for (const id of listNumericDirs(join(apiRoot, 'nature'))) {
    const nat = readValidated<RawNature>(apiRoot, validator, 'nature', id);
    const inc = nat.increased_stat?.name ?? null;
    const dec = nat.decreased_stat?.name ?? null;
    natures.push({
      slug: nat.name,
      name: pickEnglishName(nat.names, nat.name),
      increasedStat: inc,
      decreasedStat: dec,
      isNeutral: inc === null && dec === null,
    });
  }

  const pokemon: PokemonNode[] = [];
  const inEggGroup: InEggGroupEdge[] = [];
  const learnsMove: LearnsMoveEdge[] = [];
  const hasAbility: HasAbilityEdge[] = [];
  const referencedMoveIds = new Set<string>();
  const referencedAbilityIds = new Set<string>();
  const speciesDefaultSlug = new Map<string, string>();
  const evolutionChainIds = new Set<string>();

  const formCache = new Map<string, RawPokemonForm>();
  const getForm = (id: string): RawPokemonForm => {
    let cached = formCache.get(id);
    if (!cached) {
      cached = readValidated<RawPokemonForm>(apiRoot, validator, 'pokemon-form', id);
      formCache.set(id, cached);
    }
    return cached;
  };

  for (const speciesDirId of listNumericDirs(join(apiRoot, 'pokemon-species'))) {
    const sp = readValidated<RawPokemonSpecies>(apiRoot, validator, 'pokemon-species', speciesDirId);
    const speciesEnName = pickEnglishName(sp.names, sp.name);
    const introducedInGen = Number(idFromUrl(sp.generation.url));
    const hatchCycles = sp.hatch_counter && sp.hatch_counter > 0 ? sp.hatch_counter : 1;
    const spEggGroupSlugs = sp.egg_groups.map((eg) => eg.name);
    const hasNoEggs = spEggGroupSlugs.includes('no-eggs');

    for (const variety of sp.varieties) {
      const pokeId = idFromUrl(variety.pokemon.url);
      const pokePath = join(apiRoot, 'pokemon', pokeId, 'index.json');
      if (!existsSync(pokePath)) continue;

      const poke = readValidated<RawPokemon>(apiRoot, validator, 'pokemon', pokeId);

      // Condition 1: default variety OR non-battle-only/non-mega form without excluded suffix
      let passesFormRule = variety.is_default;
      let formEnName: string | undefined;
      if (poke.forms.length > 0 && poke.forms[0]) {
        const primaryForm = getForm(idFromUrl(poke.forms[0].url));
        const localizedFormName = primaryForm.form_names?.find((n) => n.language?.name === 'en')?.name;
        const localizedFullName = primaryForm.names?.find((n) => n.language?.name === 'en')?.name;
        if (localizedFullName) {
          formEnName = localizedFullName;
        } else if (localizedFormName) {
          formEnName = `${speciesEnName} (${localizedFormName})`;
        }
        if (!passesFormRule) {
          passesFormRule =
            !primaryForm.is_battle_only &&
            !primaryForm.is_mega &&
            !hasExcludedSuffix(poke.name);
        }
      }
      if (!passesFormRule) continue;

      // Condition 2: at least one scarlet-violet learnset entry
      const svMoveEntries: Array<{
        moveId: string;
        moveSlug: string;
        method: string;
        level: number;
      }> = [];

      for (const m of poke.moves) {
        for (const vgd of m.version_group_details) {
          if (
            vgd.version_group.name === 'scarlet-violet' &&
            ALLOWED_LEARN_METHODS.has(vgd.move_learn_method.name)
          ) {
            svMoveEntries.push({
              moveId: idFromUrl(m.move.url),
              moveSlug: m.move.name,
              method: vgd.move_learn_method.name,
              level: vgd.level_learned_at,
            });
          }
        }
      }

      if (svMoveEntries.length === 0) continue;

      if (variety.is_default) {
        speciesDefaultSlug.set(sp.name, poke.name);
      }
      if (sp.evolution_chain?.url) {
        evolutionChainIds.add(idFromUrl(sp.evolution_chain.url));
      }

      const genderRate = sp.gender_rate;
      const isGenderless = genderRate === -1;
      const canBeMale = !isGenderless && genderRate < 8;
      const canBeFemale = !isGenderless && genderRate > 0;
      const isDitto = poke.name === 'ditto';
      const canBreed = !hasNoEggs;

      const displayName = variety.is_default
        ? speciesEnName
        : formEnName ?? titleCaseSlug(poke.name);

      pokemon.push({
        slug: poke.name,
        speciesId: sp.id,
        speciesSlug: sp.name,
        name: displayName,
        introducedInGen,
        isDefault: poke.is_default,
        isRegional: false,
        region: null,
        requiresEverstoneForForm: false,
        genderRate,
        canBeMale,
        canBeFemale,
        isGenderless,
        isDitto,
        isBaby: sp.is_baby,
        isLegendary: sp.is_legendary,
        isMythical: sp.is_mythical,
        canBreed,
        hatchCycles,
        baseStageSlug: poke.name,
        firstBreedableStageSlug: canBreed ? poke.name : null,
        aliases: [],
      });

      for (const egSlug of spEggGroupSlugs) {
        inEggGroup.push({ from: poke.name, to: egSlug });
      }

      for (const ab of poke.abilities) {
        referencedAbilityIds.add(idFromUrl(ab.ability.url));
        hasAbility.push({
          from: poke.name,
          to: ab.ability.name,
          props: {
            slot: ab.slot,
            isHidden: ab.is_hidden,
          },
        });
      }

      // Collapse learnset by moveSlug
      const byMove = new Map<
        string,
        { moveId: string; methods: Set<string>; minLevel: number | null }
      >();
      for (const entry of svMoveEntries) {
        referencedMoveIds.add(entry.moveId);
        let acc = byMove.get(entry.moveSlug);
        if (!acc) {
          acc = { moveId: entry.moveId, methods: new Set<string>(), minLevel: null };
          byMove.set(entry.moveSlug, acc);
        }
        acc.methods.add(entry.method);
        if (entry.method === 'level-up') {
          acc.minLevel = acc.minLevel === null ? entry.level : Math.min(acc.minLevel, entry.level);
        }
      }

      for (const [moveSlug, acc] of byMove.entries()) {
        const methodOrder = ['level-up', 'machine', 'tutor', 'egg'];
        const methods = methodOrder.filter((m) => acc.methods.has(m));
        const isEggMove = acc.methods.has('egg');
        const bestDirectMethod = acc.methods.has('level-up')
          ? 'level-up'
          : acc.methods.has('machine')
            ? 'machine'
            : acc.methods.has('tutor')
              ? 'tutor'
              : null;
        const canBeDirectDonor = bestDirectMethod !== null;

        learnsMove.push({
          from: poke.name,
          to: moveSlug,
          props: {
            methods,
            isEggMove,
            canBeDirectDonor,
            bestDirectMethod,
            learnLevel: acc.methods.has('level-up') ? acc.minLevel : null,
            mirrorHerbTransferable: isEggMove,
            specialItem: null,
          },
        });
      }
    }
  }

  // Inject pichu -> volt-tackle (Light Ball exception)
  const pichuExists = pokemon.some((p) => p.slug === 'pichu');
  if (pichuExists) {
    // Ensure volt-tackle is in referencedMoveIds (find its numeric ID by scanning move dirs or known id 344)
    for (const moveDirId of listNumericDirs(join(apiRoot, 'move'))) {
      const mPath = join(apiRoot, 'move', moveDirId, 'index.json');
      const raw = JSON.parse(readFileSync(mPath, 'utf8')) as { name?: string };
      if (raw.name === 'volt-tackle') {
        referencedMoveIds.add(moveDirId);
        break;
      }
    }
    learnsMove.push({
      from: 'pichu',
      to: 'volt-tackle',
      props: {
        methods: ['light-ball'],
        isEggMove: true,
        canBeDirectDonor: false,
        bestDirectMethod: null,
        learnLevel: null,
        mirrorHerbTransferable: false,
        specialItem: 'light-ball',
      },
    });
  }

  const moves: MoveNode[] = [];
  for (const moveId of Array.from(referencedMoveIds).sort((a, b) => Number(a) - Number(b))) {
    const mv = readValidated<RawMove>(apiRoot, validator, 'move', moveId);
    const dmg = mv.damage_class.name;
    const category =
      dmg === 'physical' || dmg === 'special' || dmg === 'status' ? dmg : 'status';
    moves.push({
      slug: mv.name,
      name: pickEnglishName(mv.names, mv.name),
      type: mv.type.name,
      category,
      power: mv.power ?? null,
    });
  }

  const abilities: AbilityNode[] = [];
  for (const abId of Array.from(referencedAbilityIds).sort((a, b) => Number(a) - Number(b))) {
    const ab = readValidated<RawAbility>(apiRoot, validator, 'ability', abId);
    abilities.push({
      slug: ab.name,
      name: pickEnglishName(ab.names, ab.name),
      isHatchBooster: HATCH_BOOSTER_ABILITIES.has(ab.name),
    });
  }

  // Extract evolution edges for default species slugs; regional overrides are applied in postprocess
  const evolvesTo: EvolvesToEdge[] = [];
  const walkChain = (link: RawChainLink) => {
    const fromSlug = speciesDefaultSlug.get(link.species.name);
    for (const child of link.evolves_to) {
      const toSlug = speciesDefaultSlug.get(child.species.name);
      if (fromSlug && toSlug) {
        const detail = pickPrimaryEvolutionDetail(child.evolution_details, toSlug);
        const trigger = mapTrigger(detail?.trigger?.name);
        const itemSlug = detail?.item?.name ?? detail?.held_item?.name ?? null;
        const requiresTrade = trigger === 'trade';
        const requiresStone = itemSlug !== null && EVOLUTION_STONES.has(itemSlug);
        const requiresItem = requiresStone || itemSlug !== null;
        const requiresFriendship =
          (detail?.min_happiness !== null && detail?.min_happiness !== undefined) ||
          (detail?.min_affection !== null && detail?.min_affection !== undefined);

        evolvesTo.push({
          from: fromSlug,
          to: toSlug,
          props: {
            trigger,
            minLevel: detail?.min_level ?? null,
            item: itemSlug,
            requiresTrade,
            requiresStone,
            requiresItem,
            requiresFriendship,
            timeOfDay: mapTimeOfDay(detail?.time_of_day),
            genderRequired: mapGenderRequired(detail?.gender),
            conditionNote: buildEvolutionConditionNote(detail),
          },
        });
      }
      walkChain(child);
    }
  };

  for (const chainId of Array.from(evolutionChainIds).sort((a, b) => Number(a) - Number(b))) {
    const chain = readValidated<RawEvolutionChain>(apiRoot, validator, 'evolution-chain', chainId);
    walkChain(chain.chain);
  }

  return {
    generatedFromCommit,
    pokemon,
    eggGroups,
    moves,
    abilities,
    natures,
    inEggGroup,
    learnsMove,
    hasAbility,
    evolvesTo,
  };
}
