import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { PokedexSeedPayload } from '@pokebreeder/core';
import type { ParamValue } from '@relate/relate';
import { openRelateStore } from '@pokebreeder/relate-node';
import type { ExtractedGraph } from './types.ts';

export interface BuildStoresResult {
  rlPath: string;
  seedPath: string;
  seedHash12: string;
  catalogPath: string;
  catalogBytes: number;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export function buildSeedPayload(graph: ExtractedGraph): PokedexSeedPayload {
  return {
    schemaVersion: 'seed-v1',
    domainPerimeter: 'strict-gen9-scarlet-violet',
    generatedFromCommit: graph.generatedFromCommit,
    nodes: {
      pokemon: graph.pokemon.map((p) => ({ ...p })),
      eggGroups: graph.eggGroups.map((eg) => ({ ...eg })),
      moves: graph.moves.map((m) => ({ ...m })),
      abilities: graph.abilities.map((a) => ({ ...a })),
      natures: graph.natures.map((n) => ({ ...n })),
    },
    edges: {
      inEggGroup: graph.inEggGroup.map((e) => ({ from: e.from, to: e.to })),
      learnsMove: graph.learnsMove.map((e) => ({
        from: e.from,
        to: e.to,
        props: { ...e.props },
      })),
      hasAbility: graph.hasAbility.map((e) => ({
        from: e.from,
        to: e.to,
        props: { ...e.props },
      })),
      evolvesTo: graph.evolvesTo.map((e) => ({
        from: e.from,
        to: e.to,
        props: { ...e.props },
      })),
    },
  };
}

function createDeterministicGzip(jsonText: string): Buffer {
  const raw = gzipSync(Buffer.from(jsonText, 'utf8'), { level: 9 });
  // Normalize gzip header mtime (bytes 4..7 = 0) and OS byte (byte 9 = 3) for cross-OS determinism
  const out = Buffer.from(raw);
  out[4] = 0;
  out[5] = 0;
  out[6] = 0;
  out[7] = 0;
  out[9] = 3;
  return out;
}

function writeRelateDb(rlPath: string, payload: PokedexSeedPayload): void {
  mkdirSync(dirname(rlPath), { recursive: true });
  for (const suffix of ['', '-wal', '-shm', '.wal', '.shm']) {
    const target = `${rlPath}${suffix}`;
    if (existsSync(target)) {
      rmSync(target, { recursive: true, force: true });
    }
  }

  const store = openRelateStore(rlPath, { readOnly: false });

  const indexes = [
    'CREATE INDEX ON :Pokemon(slug)',
    'CREATE INDEX ON :EggGroup(slug)',
    'CREATE INDEX ON :Move(slug)',
    'CREATE INDEX ON :Ability(slug)',
    'CREATE INDEX ON :Nature(slug)',
    'CREATE INDEX ON :Pokemon(canBreed)',
    'CREATE INDEX ON :Ability(isHatchBooster)',
  ];
  for (const stmt of indexes) {
    store.querySync(stmt);
  }

  const runBatched = (cypher: string, rows: ParamValue[], chunkSize = 500) => {
    for (const batch of chunkArray(rows, chunkSize)) {
      store.begin();
      try {
        store.querySync(cypher, { rows: batch });
        store.commit();
      } catch (err) {
        store.rollback();
        throw err;
      }
    }
  };

  runBatched(
    `UNWIND $rows AS r CREATE (:Pokemon {
      slug: r.slug,
      speciesId: r.speciesId,
      speciesSlug: r.speciesSlug,
      name: r.name,
      introducedInGen: r.introducedInGen,
      isDefault: r.isDefault,
      isRegional: r.isRegional,
      region: r.region,
      requiresEverstoneForForm: r.requiresEverstoneForForm,
      genderRate: r.genderRate,
      canBeMale: r.canBeMale,
      canBeFemale: r.canBeFemale,
      isGenderless: r.isGenderless,
      isDitto: r.isDitto,
      isBaby: r.isBaby,
      isLegendary: r.isLegendary,
      isMythical: r.isMythical,
      canBreed: r.canBreed,
      hatchCycles: r.hatchCycles,
      baseStageSlug: r.baseStageSlug,
      firstBreedableStageSlug: r.firstBreedableStageSlug,
      aliases: r.aliases
    })`,
    payload.nodes.pokemon as ParamValue[]
  );

  runBatched(
    'UNWIND $rows AS r CREATE (:EggGroup { slug: r.slug, name: r.name })',
    payload.nodes.eggGroups as ParamValue[]
  );

  runBatched(
    'UNWIND $rows AS r CREATE (:Move { slug: r.slug, name: r.name, type: r.type, category: r.category, power: r.power })',
    payload.nodes.moves as ParamValue[]
  );

  runBatched(
    'UNWIND $rows AS r CREATE (:Ability { slug: r.slug, name: r.name, isHatchBooster: r.isHatchBooster })',
    payload.nodes.abilities as ParamValue[]
  );

  runBatched(
    'UNWIND $rows AS r CREATE (:Nature { slug: r.slug, name: r.name, increasedStat: r.increasedStat, decreasedStat: r.decreasedStat, isNeutral: r.isNeutral })',
    payload.nodes.natures as ParamValue[]
  );

  runBatched(
    'UNWIND $rows AS r MATCH (p:Pokemon { slug: r.from }), (eg:EggGroup { slug: r.to }) CREATE (p)-[:IN_EGG_GROUP]->(eg)',
    payload.edges.inEggGroup as ParamValue[],
    1000
  );

  runBatched(
    `UNWIND $rows AS r
     MATCH (p:Pokemon { slug: r.from }), (m:Move { slug: r.to })
     CREATE (p)-[:LEARNS_MOVE {
       methods: r.props.methods,
       isEggMove: r.props.isEggMove,
       canBeDirectDonor: r.props.canBeDirectDonor,
       bestDirectMethod: r.props.bestDirectMethod,
       learnLevel: r.props.learnLevel,
       mirrorHerbTransferable: r.props.mirrorHerbTransferable,
       specialItem: r.props.specialItem
     }]->(m)`,
    payload.edges.learnsMove as ParamValue[],
    1000
  );

  runBatched(
    `UNWIND $rows AS r
     MATCH (p:Pokemon { slug: r.from }), (a:Ability { slug: r.to })
     CREATE (p)-[:HAS_ABILITY { slot: r.props.slot, isHidden: r.props.isHidden }]->(a)`,
    payload.edges.hasAbility as ParamValue[],
    1000
  );

  runBatched(
    `UNWIND $rows AS r
     MATCH (a:Pokemon { slug: r.from }), (b:Pokemon { slug: r.to })
     CREATE (a)-[:EVOLVES_TO {
       trigger: r.props.trigger,
       minLevel: r.props.minLevel,
       item: r.props.item,
       requiresTrade: r.props.requiresTrade,
       requiresStone: r.props.requiresStone,
       requiresItem: r.props.requiresItem,
       requiresFriendship: r.props.requiresFriendship,
       timeOfDay: r.props.timeOfDay,
       genderRequired: r.props.genderRequired,
       conditionNote: r.props.conditionNote
     }]->(b)`,
    payload.edges.evolvesTo as ParamValue[],
    1000
  );

  store.checkpoint();
}

function buildCatalogSource(graph: ExtractedGraph): string {
  const pokemon = graph.pokemon.map((p) => ({
    slug: p.slug,
    name: p.name,
    speciesSlug: p.speciesSlug,
    canBreed: p.canBreed,
    aliases: p.aliases,
  }));

  const eggGroups = graph.eggGroups.map((eg) => ({
    slug: eg.slug,
    name: eg.name,
  }));

  const moves = graph.moves.map((m) => ({
    slug: m.slug,
    name: m.name,
    type: m.type,
    category: m.category,
    power: m.power,
  }));

  const abilities = graph.abilities.map((a) => ({
    slug: a.slug,
    name: a.name,
    isHatchBooster: a.isHatchBooster,
  }));

  const natures = graph.natures.map((n) => ({
    slug: n.slug,
    name: n.name,
    increasedStat: n.increasedStat,
    decreasedStat: n.decreasedStat,
    isNeutral: n.isNeutral,
  }));

  const lines = [
    '// AUTO-GENERATED BY tools/etl (B01). DO NOT EDIT MANUALLY.',
    '// Source: PokeAPI/api-data (BSD-3-Clause), Strict Gen 9 English-only perimeter.',
    '',
    `export const CATALOG_COMMIT = ${JSON.stringify(graph.generatedFromCommit)} as const;`,
    '',
    'export interface CatalogPokemon {',
    '  readonly slug: string;',
    '  readonly name: string;',
    '  readonly speciesSlug: string;',
    '  readonly canBreed: boolean;',
    '  readonly aliases: readonly string[];',
    '}',
    '',
    'export interface CatalogEggGroup {',
    '  readonly slug: string;',
    '  readonly name: string;',
    '}',
    '',
    'export interface CatalogMove {',
    '  readonly slug: string;',
    '  readonly name: string;',
    '  readonly type: string;',
    "  readonly category: 'physical' | 'special' | 'status';",
    '  readonly power: number | null;',
    '}',
    '',
    'export interface CatalogAbility {',
    '  readonly slug: string;',
    '  readonly name: string;',
    '  readonly isHatchBooster: boolean;',
    '}',
    '',
    'export interface CatalogNature {',
    '  readonly slug: string;',
    '  readonly name: string;',
    '  readonly increasedStat: string | null;',
    '  readonly decreasedStat: string | null;',
    '  readonly isNeutral: boolean;',
    '}',
    '',
    `export const CATALOG_POKEMON: readonly CatalogPokemon[] = ${JSON.stringify(pokemon)};`,
    '',
    `export const CATALOG_EGG_GROUPS: readonly CatalogEggGroup[] = ${JSON.stringify(eggGroups)};`,
    '',
    `export const CATALOG_MOVES: readonly CatalogMove[] = ${JSON.stringify(moves)};`,
    '',
    `export const CATALOG_ABILITIES: readonly CatalogAbility[] = ${JSON.stringify(abilities)};`,
    '',
    `export const CATALOG_NATURES: readonly CatalogNature[] = ${JSON.stringify(natures)};`,
    '',
  ];
  return lines.join('\n');
}

/**
 * Emits all three synchronized B01 artifacts in a single deterministic pass:
 * 1) `data/pokedex.rl`
 * 2) `artifacts/db/pokedex-seed-<12-hex>.json.gz`
 * 3) `packages/core/src/generated/catalog.ts`
 */
export function buildAllStores(rootDir: string, graph: ExtractedGraph): BuildStoresResult {
  const payload = buildSeedPayload(graph);
  const gzBuf = createDeterministicGzip(JSON.stringify(payload));
  const seedHash12 = createHash('sha256').update(gzBuf).digest('hex').slice(0, 12);

  const dbArtifactsDir = join(rootDir, 'artifacts', 'db');
  mkdirSync(dbArtifactsDir, { recursive: true });
  for (const entry of readdirSync(dbArtifactsDir)) {
    if (/^pokedex-seed-[a-f0-9]+\.json\.gz$/.test(entry)) {
      rmSync(join(dbArtifactsDir, entry), { force: true });
    }
  }
  const seedPath = join(dbArtifactsDir, `pokedex-seed-${seedHash12}.json.gz`);
  writeFileSync(seedPath, gzBuf);

  const rlPath = join(rootDir, 'data', 'pokedex.rl');
  writeRelateDb(rlPath, payload);

  const catalogPath = join(rootDir, 'packages', 'core', 'src', 'generated', 'catalog.ts');
  mkdirSync(dirname(catalogPath), { recursive: true });
  const catalogSrc = buildCatalogSource(graph);
  writeFileSync(catalogPath, catalogSrc, 'utf8');

  const catalogBytes = Buffer.byteLength(catalogSrc, 'utf8');
  if (catalogBytes > 512 * 1024) {
    throw new Error(`catalog.ts (${catalogBytes} bytes) exceeds 512 KB repo hygiene limit.`);
  }

  return {
    rlPath,
    seedPath,
    seedHash12,
    catalogPath,
    catalogBytes,
  };
}
