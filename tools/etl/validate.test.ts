import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { PokedexSeedPayload } from '@pokebreeder/core';
import { openRelateStore, type RelateStore } from '@pokebreeder/relate-node';
import initWasm, { RelateDb } from '@relate/relate-wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import { SPECIAL_CONDITION_NOTES, type RegionalOverridesFile } from './src/postprocess.ts';

function resolveRepoRoot(): string {
  let cur = process.cwd();
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(cur, 'data', 'pokedex.rl')) && existsSync(join(cur, 'packages', 'core'))) {
      return cur;
    }
    cur = resolve(cur, '..');
  }
  throw new Error(`Cannot locate repository root from cwd: ${process.cwd()}`);
}

function hydrateWasmFromPayload(wdb: RelateDb, payload: PokedexSeedPayload): void {
  const exec = (cypher: string, params?: Record<string, unknown>) => {
    const raw = wdb.execute(cypher, params ? JSON.stringify(params) : null);
    const env = JSON.parse(raw) as { error: unknown; rows: Record<string, unknown>[] };
    if (env.error) {
      throw new Error(`WASM Cypher error: ${JSON.stringify(env.error)} in ${cypher}`);
    }
    return env.rows;
  };

  for (const idx of [
    'CREATE INDEX ON :Pokemon(slug)',
    'CREATE INDEX ON :EggGroup(slug)',
    'CREATE INDEX ON :Move(slug)',
    'CREATE INDEX ON :Ability(slug)',
    'CREATE INDEX ON :Nature(slug)',
    'CREATE INDEX ON :Pokemon(canBreed)',
    'CREATE INDEX ON :Ability(isHatchBooster)',
  ]) {
    exec(idx);
  }

  const chunk = <T>(arr: T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  };

  for (const rows of chunk(payload.nodes.pokemon, 500)) {
    exec(
      `UNWIND $rows AS r CREATE (:Pokemon {
        slug: r.slug, speciesId: r.speciesId, speciesSlug: r.speciesSlug, name: r.name,
        introducedInGen: r.introducedInGen, isDefault: r.isDefault, isRegional: r.isRegional,
        region: r.region, requiresEverstoneForForm: r.requiresEverstoneForForm,
        genderRate: r.genderRate, canBeMale: r.canBeMale, canBeFemale: r.canBeFemale,
        isGenderless: r.isGenderless, isDitto: r.isDitto, isBaby: r.isBaby,
        isLegendary: r.isLegendary, isMythical: r.isMythical, canBreed: r.canBreed,
        hatchCycles: r.hatchCycles, baseStageSlug: r.baseStageSlug,
        firstBreedableStageSlug: r.firstBreedableStageSlug, aliases: r.aliases
      })`,
      { rows }
    );
  }

  exec('UNWIND $rows AS r CREATE (:EggGroup { slug: r.slug, name: r.name })', {
    rows: payload.nodes.eggGroups,
  });

  for (const rows of chunk(payload.nodes.moves, 500)) {
    exec(
      'UNWIND $rows AS r CREATE (:Move { slug: r.slug, name: r.name, type: r.type, category: r.category, power: r.power })',
      { rows }
    );
  }

  for (const rows of chunk(payload.nodes.abilities, 500)) {
    exec(
      'UNWIND $rows AS r CREATE (:Ability { slug: r.slug, name: r.name, isHatchBooster: r.isHatchBooster })',
      { rows }
    );
  }

  exec(
    'UNWIND $rows AS r CREATE (:Nature { slug: r.slug, name: r.name, increasedStat: r.increasedStat, decreasedStat: r.decreasedStat, isNeutral: r.isNeutral })',
    { rows: payload.nodes.natures }
  );

  for (const rows of chunk(payload.edges.inEggGroup, 1000)) {
    exec(
      'UNWIND $rows AS r MATCH (p:Pokemon { slug: r.from }), (eg:EggGroup { slug: r.to }) CREATE (p)-[:IN_EGG_GROUP]->(eg)',
      { rows }
    );
  }

  for (const rows of chunk(payload.edges.learnsMove, 1000)) {
    exec(
      `UNWIND $rows AS r MATCH (p:Pokemon { slug: r.from }), (m:Move { slug: r.to })
       CREATE (p)-[:LEARNS_MOVE {
         methods: r.props.methods, isEggMove: r.props.isEggMove,
         canBeDirectDonor: r.props.canBeDirectDonor, bestDirectMethod: r.props.bestDirectMethod,
         learnLevel: r.props.learnLevel, mirrorHerbTransferable: r.props.mirrorHerbTransferable,
         specialItem: r.props.specialItem
       }]->(m)`,
      { rows }
    );
  }

  for (const rows of chunk(payload.edges.hasAbility, 1000)) {
    exec(
      'UNWIND $rows AS r MATCH (p:Pokemon { slug: r.from }), (a:Ability { slug: r.to }) CREATE (p)-[:HAS_ABILITY { slot: r.props.slot, isHidden: r.props.isHidden }]->(a)',
      { rows }
    );
  }

  for (const rows of chunk(payload.edges.evolvesTo, 1000)) {
    exec(
      `UNWIND $rows AS r MATCH (a:Pokemon { slug: r.from }), (b:Pokemon { slug: r.to })
       CREATE (a)-[:EVOLVES_TO {
         trigger: r.props.trigger, minLevel: r.props.minLevel, item: r.props.item,
         requiresTrade: r.props.requiresTrade, requiresStone: r.props.requiresStone,
         requiresItem: r.props.requiresItem, requiresFriendship: r.props.requiresFriendship,
         timeOfDay: r.props.timeOfDay, genderRequired: r.props.genderRequired,
         conditionNote: r.props.conditionNote
       }]->(b)`,
      { rows }
    );
  }
}

function queryWasm(wdb: RelateDb, cypher: string, params?: Record<string, unknown>): Record<string, unknown>[] {
  const raw = wdb.execute(cypher, params ? JSON.stringify(params) : null);
  const env = JSON.parse(raw) as { error: unknown; rows: Record<string, unknown>[] };
  if (env.error) {
    throw new Error(`WASM query failed: ${JSON.stringify(env.error)}`);
  }
  return env.rows;
}

describe('F0.4 · Strict Gen 9 RelateDB Validation & Dual-Store Parity', () => {
  let rootDir: string;
  let rlStore: RelateStore;
  let wasmDb: RelateDb;
  let payload: PokedexSeedPayload;

  beforeAll(async () => {
    rootDir = resolveRepoRoot();
    rlStore = openRelateStore(join(rootDir, 'data', 'pokedex.rl'), { readOnly: true });

    const dbArtifactsDir = join(rootDir, 'artifacts', 'db');
    const seedFile = readdirSync(dbArtifactsDir).find((f) =>
      /^pokedex-seed-[a-f0-9]{12}\.json\.gz$/.test(f)
    );
    expect(seedFile).toBeDefined();

    const gzBuf = readFileSync(join(dbArtifactsDir, seedFile!));
    const jsonText = gunzipSync(gzBuf).toString('utf8');
    payload = JSON.parse(jsonText) as PokedexSeedPayload;
    expect(payload.schemaVersion).toBe('seed-v1');
    expect(payload.domainPerimeter).toBe('strict-gen9-scarlet-violet');

    const wasmBytes = readFileSync(
      join(rootDir, 'node_modules', '@relate', 'relate-wasm', 'relate_bg.wasm')
    );
    await initWasm({ module_or_path: wasmBytes });
    wasmDb = new RelateDb();
    hydrateWasmFromPayload(wasmDb, payload);
  });

  it('1. validates regional-evolutions.json override endpoints against Strict SV roster', () => {
    const overrides = JSON.parse(
      readFileSync(join(rootDir, 'tools', 'etl', 'overrides', 'regional-evolutions.json'), 'utf8')
    ) as RegionalOverridesFile;
    const slugs = new Set(payload.nodes.pokemon.map((p) => String(p.slug)));

    for (const edge of overrides.evolutionEdges) {
      expect(slugs.has(edge.from), `Missing override from: ${edge.from}`).toBe(true);
      expect(slugs.has(edge.to), `Missing override to: ${edge.to}`).toBe(true);
    }
    for (const flag of overrides.formFlags) {
      expect(slugs.has(flag.slug), `Missing override formFlag: ${flag.slug}`).toBe(true);
    }
  });

  it('2. enforces structural counts, zero duplicates, zero orphans, and zero prohibited IP properties', () => {
    const countNode = (label: string) =>
      Number(rlStore.querySync<{ c: number }>(`MATCH (n:${label}) RETURN count(n) AS c`)[0]!.c);

    expect(countNode('EggGroup')).toBe(15);
    expect(countNode('Nature')).toBe(25);
    expect(
      Number(
        rlStore.querySync<{ c: number }>(
          'MATCH (a:Ability { isHatchBooster: true }) RETURN count(a) AS c'
        )[0]!.c
      )
    ).toBe(3);
    expect(
      Number(
        rlStore.querySync<{ c: number }>(
          'MATCH (p:Pokemon { isDitto: true }) RETURN count(p) AS c'
        )[0]!.c
      )
    ).toBe(1);

    // Zero duplicate slugs
    for (const [label, arr] of [
      ['Pokemon', payload.nodes.pokemon],
      ['EggGroup', payload.nodes.eggGroups],
      ['Move', payload.nodes.moves],
      ['Ability', payload.nodes.abilities],
      ['Nature', payload.nodes.natures],
    ] as const) {
      const slugs = arr.map((x) => String(x.slug));
      expect(new Set(slugs).size, `Duplicate slug in ${label}`).toBe(slugs.length);
    }

    // Zero orphan Pokemon without :IN_EGG_GROUP
    const orphans = rlStore.querySync<{ slug: string }>(
      'MATCH (p:Pokemon) WHERE NOT (p)-[:IN_EGG_GROUP]->(:EggGroup) RETURN p.slug AS slug'
    );
    expect(orphans).toEqual([]);

    // Zero prohibited IP keys in serialized seed
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toMatch(/\b(flavor_text|flavorText|sprite_url|spriteUrl|artwork_url|artworkUrl|cry_url|cryUrl)\b/);
  });

  it('3. enforces Gen 9 domain invariants (dimorphism, bloodmoon, manaphy/phione, baby, light-ball)', () => {
    const pokeBySlug = new Map(payload.nodes.pokemon.map((p) => [String(p.slug), p]));
    const eggGroupsOf = new Map<string, Set<string>>();
    for (const e of payload.edges.inEggGroup) {
      let set = eggGroupsOf.get(e.from);
      if (!set) {
        set = new Set<string>();
        eggGroupsOf.set(e.from, set);
      }
      set.add(e.to);
    }

    for (const p of payload.nodes.pokemon) {
      const slug = String(p.slug);
      const egs = eggGroupsOf.get(slug);
      expect(egs?.has('no-eggs') ?? false).toBe(!p.canBreed);
      expect(Number(p.hatchCycles)).toBeGreaterThan(0);
      expect(pokeBySlug.has(String(p.baseStageSlug))).toBe(true);

      const gr = Number(p.genderRate);
      if (gr === -1) {
        expect(p.isGenderless).toBe(true);
        expect(p.canBeMale).toBe(false);
        expect(p.canBeFemale).toBe(false);
      } else if (gr === 0) {
        expect(p.canBeMale).toBe(true);
        expect(p.canBeFemale).toBe(false);
      } else if (gr === 8) {
        expect(p.canBeMale).toBe(false);
        expect(p.canBeFemale).toBe(true);
      } else {
        expect(p.canBeMale).toBe(true);
        expect(p.canBeFemale).toBe(true);
      }
    }

    // Dimorphisms (all 4 mono-sex lines)
    expect(pokeBySlug.get('indeedee-male')?.genderRate).toBe(0);
    expect(pokeBySlug.get('indeedee-female')?.genderRate).toBe(8);
    expect(pokeBySlug.get('meowstic-male')?.genderRate).toBe(0);
    expect(pokeBySlug.get('meowstic-female')?.genderRate).toBe(8);
    expect(pokeBySlug.get('oinkologne-male')?.genderRate).toBe(0);
    expect(pokeBySlug.get('oinkologne-female')?.genderRate).toBe(8);
    expect(pokeBySlug.get('basculegion-male')?.genderRate).toBe(0);
    expect(pokeBySlug.get('basculegion-female')?.genderRate).toBe(8);

    // Regional baseStageSlug preservation vs evolved-only regional collapse
    expect(pokeBySlug.get('wooper-paldea')?.baseStageSlug).toBe('wooper-paldea');
    expect(pokeBySlug.get('clodsire')?.baseStageSlug).toBe('wooper-paldea');
    expect(pokeBySlug.get('basculegion-male')?.baseStageSlug).toBe('basculin-white-striped');
    expect(pokeBySlug.get('basculegion-female')?.baseStageSlug).toBe('basculin-white-striped');
    expect(pokeBySlug.get('raichu-alola')?.baseStageSlug).toBe('pichu');
    expect(pokeBySlug.get('raichu-alola')?.firstBreedableStageSlug).toBe('pikachu');

    // Evolution-learned moves preserve learnLevel === 0 (distinct from null)
    const evoLearnedZero = payload.edges.learnsMove.filter((e) => e.props.learnLevel === 0);
    expect(evoLearnedZero.length).toBeGreaterThan(0);

    // Bloodmoon Ursaluna
    expect(pokeBySlug.get('ursaluna-bloodmoon')?.canBreed).toBe(false);

    // Manaphy / Phione zero phione -> manaphy evolution
    const phioneToManaphy = payload.edges.evolvesTo.filter(
      (e) => e.from === 'phione' && e.to === 'manaphy'
    );
    expect(phioneToManaphy).toEqual([]);

    // Baby Pokemon resolution without Incense
    for (const baby of ['pichu', 'riolu', 'munchlax', 'azurill', 'bonsly', 'happiny']) {
      const b = pokeBySlug.get(baby);
      expect(b?.isBaby).toBe(true);
      expect(b?.canBreed).toBe(false);
      expect(b?.firstBreedableStageSlug).not.toBeNull();
    }

    // requiresStone => requiresItem
    for (const evo of payload.edges.evolvesTo) {
      if (evo.props.requiresStone) {
        expect(evo.props.requiresItem).toBe(true);
      }
    }

    // Light Ball vs Mirror Herb
    const voltTackle = payload.edges.learnsMove.find(
      (e) => e.from === 'pichu' && e.to === 'volt-tackle'
    );
    expect(voltTackle?.props.mirrorHerbTransferable).toBe(false);
    expect(voltTackle?.props.specialItem).toBe('light-ball');
    for (const lm of payload.edges.learnsMove) {
      if (lm.props.isEggMove && !(lm.from === 'pichu' && lm.to === 'volt-tackle')) {
        expect(lm.props.mirrorHerbTransferable).toBe(true);
      }
    }
  });

  it('4. computes and logs the classic Egg Move hop-distance distribution histogram', () => {
    const pokeBySlug = new Map(payload.nodes.pokemon.map((p) => [String(p.slug), p]));
    const eggGroupsByPoke = new Map<string, string[]>();
    for (const e of payload.edges.inEggGroup) {
      if (e.to === 'ditto' || e.to === 'no-eggs') continue;
      const list = eggGroupsByPoke.get(e.from) ?? [];
      list.push(e.to);
      eggGroupsByPoke.set(e.from, list);
    }

    // Adjacency between breedable Pokemon sharing >=1 EggGroup
    const byEggGroup = new Map<string, string[]>();
    for (const [slug, egs] of eggGroupsByPoke.entries()) {
      for (const eg of egs) {
        const list = byEggGroup.get(eg) ?? [];
        list.push(slug);
        byEggGroup.set(eg, list);
      }
    }

    // Group learnsMove by move
    const learnsByMove = new Map<
      string,
      Map<string, { isEggMove: boolean; canBeDirectDonor: boolean; mirrorHerbTransferable: boolean }>
    >();
    for (const lm of payload.edges.learnsMove) {
      let m = learnsByMove.get(lm.to);
      if (!m) {
        m = new Map();
        learnsByMove.set(lm.to, m);
      }
      m.set(lm.from, {
        isEggMove: Boolean(lm.props.isEggMove),
        canBeDirectDonor: Boolean(lm.props.canBeDirectDonor),
        mirrorHerbTransferable: Boolean(lm.props.mirrorHerbTransferable),
      });
    }

    const histogram = {
      '1-hop': 0,
      '2-hop': 0,
      '3-hop': 0,
      '4+-hop': 0,
      'Mirror-Herb-only': 0,
      unreachable: 0,
    };

    /** `<move> <- <target>` identities of every Egg Move classified as unreachable. */
    const unreachableKeys: string[] = [];
    // F0.4 whitelist: the only tolerated unreachable Egg Move pair is Volt Tackle on
    // Pichu (Pichu cannot breed; the move is Light-Ball exclusive and never Mirror-Herb
    // transferable). Any other entry here is a data regression.
    const UNREACHABLE_WHITELIST = ['volt-tackle <- pichu'];

    for (const [moveSlug, learners] of learnsByMove.entries()) {
      const directDonors = new Set<string>();
      for (const [slug, info] of learners.entries()) {
        const p = pokeBySlug.get(slug);
        if (p && p.canBreed && p.canBeMale && info.canBeDirectDonor) {
          directDonors.add(slug);
        }
      }

      for (const [targetSlug, info] of learners.entries()) {
        if (!info.isEggMove) continue;
        const targetNode = pokeBySlug.get(targetSlug);
        const breedSlug = targetNode?.firstBreedableStageSlug
          ? String(targetNode.firstBreedableStageSlug)
          : null;
        const breedNode = breedSlug ? pokeBySlug.get(breedSlug) : undefined;
        if (!breedNode || !breedNode.canBreed || !breedNode.canBeFemale) {
          if (info.mirrorHerbTransferable && directDonors.size > 0) {
            histogram['Mirror-Herb-only']++;
          } else {
            histogram.unreachable++;
            unreachableKeys.push(`${moveSlug} <- ${targetSlug}`);
          }
          continue;
        }

        // BFS backwards from breedNode across male/female bridges to any directDonor
        const dist = new Map<string, number>([[breedNode.slug as string, 0]]);
        const queue: string[] = [breedNode.slug as string];
        let foundHop: number | null = null;

        while (queue.length > 0 && foundHop === null) {
          const cur = queue.shift()!;
          const d = dist.get(cur)!;
          if (d >= 5) continue;
          const egs = eggGroupsByPoke.get(cur) ?? [];
          for (const eg of egs) {
            for (const neighbor of byEggGroup.get(eg) ?? []) {
              if (neighbor === cur) continue;
              const nNode = pokeBySlug.get(neighbor);
              if (!nNode || !nNode.canBreed) continue;
              const nextHop = d + 1;
              if (directDonors.has(neighbor)) {
                foundHop = nextHop;
                break;
              }
              const nInfo = learners.get(neighbor);
              if (
                !dist.has(neighbor) &&
                nNode.canBeMale &&
                nNode.canBeFemale &&
                nInfo &&
                (nInfo.isEggMove || nInfo.canBeDirectDonor)
              ) {
                dist.set(neighbor, nextHop);
                queue.push(neighbor);
              }
            }
            if (foundHop !== null) break;
          }
        }

        if (foundHop === 1) histogram['1-hop']++;
        else if (foundHop === 2) histogram['2-hop']++;
        else if (foundHop === 3) histogram['3-hop']++;
        else if (foundHop !== null && foundHop >= 4) histogram['4+-hop']++;
        else if (info.mirrorHerbTransferable && learners.size > 1) histogram['Mirror-Herb-only']++;
        else {
          histogram.unreachable++;
          unreachableKeys.push(`${moveSlug} <- ${targetSlug}`);
        }
      }
    }

    console.log('[F0.4] Classic Egg Move hop-distance histogram:', JSON.stringify(histogram));
    expect(histogram['1-hop'] + histogram['2-hop'] + histogram['3-hop']).toBeGreaterThan(0);
    unreachableKeys.sort();
    expect(
      unreachableKeys,
      'unreachable Egg Move pairs must exactly match the F0.4 whitelist'
    ).toEqual(UNREACHABLE_WHITELIST);
  });

  const goldenCases: Array<{
    name: string;
    cypher: string;
    params?: Record<string, unknown>;
    /** Exact expected rows (asserted against the Node store), or 'nonEmpty' for a non-empty result. */
    expected?: Record<string, unknown>[] | 'nonEmpty';
  }> = [
    {
      name: 'G01 · 1-hop classic donor for Pichu Fake Out',
      cypher: `
        MATCH (t:Pokemon { slug: "pichu" })-[:LEARNS_MOVE { isEggMove: true }]->(m:Move { slug: "fake-out" })
        MATCH (b:Pokemon { slug: t.firstBreedableStageSlug })-[:IN_EGG_GROUP]->(eg:EggGroup)<-[:IN_EGG_GROUP]-(d:Pokemon)
        MATCH (d)-[dm:LEARNS_MOVE]->(m)
        WHERE eg.slug <> "ditto" AND d.canBreed = true AND d.canBeMale = true AND dm.canBeDirectDonor = true
        RETURN DISTINCT d.slug AS donor ORDER BY donor LIMIT 10
      `,
      expected: 'nonEmpty',
    },
    {
      name: 'G02 · 2-hop chain across shared EggGroup',
      cypher: `
        MATCH (t:Pokemon { slug: "charmander" })-[:LEARNS_MOVE { isEggMove: true }]->(m:Move { slug: "belly-drum" })
        MATCH (t)-[:IN_EGG_GROUP]->(eg1:EggGroup)<-[:IN_EGG_GROUP]-(b:Pokemon)-[:IN_EGG_GROUP]->(eg2:EggGroup)<-[:IN_EGG_GROUP]-(d:Pokemon)
        MATCH (b)-[bm:LEARNS_MOVE]->(m), (d)-[dm:LEARNS_MOVE]->(m)
        WHERE eg1.slug <> "ditto" AND eg2.slug <> "ditto"
          AND b.canBreed = true AND b.canBeMale = true AND b.canBeFemale = true
          AND d.canBreed = true AND d.canBeMale = true AND dm.canBeDirectDonor = true
          AND (bm.isEggMove = true OR bm.canBeDirectDonor = true)
        RETURN DISTINCT b.slug AS bridge, d.slug AS donor ORDER BY bridge, donor LIMIT 10
      `,
      expected: 'nonEmpty',
    },
    {
      name: 'G03 · Scyther -> Scizor vs Kleavor evolution branching',
      cypher: `
        MATCH (s:Pokemon { slug: "scyther" })-[e:EVOLVES_TO]->(t:Pokemon)
        RETURN t.slug AS target, e.requiresTrade AS requiresTrade, e.requiresItem AS requiresItem, e.item AS item
        ORDER BY target
      `,
      expected: [
        { target: 'kleavor', requiresTrade: false, requiresItem: true, item: 'black-augurite' },
        { target: 'scizor', requiresTrade: true, requiresItem: true, item: 'metal-coat' },
      ],
    },
    {
      name: 'G04 · forbid_trade pruning excludes trade evolutions',
      cypher: `
        MATCH (s:Pokemon { slug: "scyther" })-[e:EVOLVES_TO]->(t:Pokemon)
        WHERE e.requiresTrade = false
        RETURN t.slug AS target ORDER BY target
      `,
      expected: [{ target: 'kleavor' }],
    },
    {
      name: 'G05 · forbid_evo_items pruning excludes item evolutions',
      cypher: `
        MATCH (v:Pokemon { slug: "vulpix-alola" })-[e:EVOLVES_TO]->(t:Pokemon)
        WHERE e.requiresItem = false
        RETURN t.slug AS target
      `,
      expected: [],
    },
    {
      name: 'G06 · Baby Pokemon baseStageSlug & firstBreedableStageSlug (Pichu, Riolu)',
      cypher: `
        MATCH (p:Pokemon) WHERE p.slug IN ["pichu", "riolu", "munchlax"]
        RETURN p.slug AS slug, p.isBaby AS isBaby, p.canBreed AS canBreed, p.baseStageSlug AS base, p.firstBreedableStageSlug AS breedable
        ORDER BY slug
      `,
      expected: [
        { slug: 'munchlax', isBaby: true, canBreed: false, base: 'munchlax', breedable: 'snorlax' },
        { slug: 'pichu', isBaby: true, canBreed: false, base: 'pichu', breedable: 'pikachu' },
        { slug: 'riolu', isBaby: true, canBreed: false, base: 'riolu', breedable: 'lucario' },
      ],
    },
    {
      name: 'G07 · Regional Everstone form flag (vulpix-alola vs wooper-paldea vs raichu-alola)',
      cypher: `
        MATCH (p:Pokemon) WHERE p.slug IN ["vulpix-alola", "wooper-paldea", "raichu-alola"]
        RETURN p.slug AS slug, p.isRegional AS isRegional, p.region AS region, p.requiresEverstoneForForm AS everstone
        ORDER BY slug
      `,
      expected: [
        { slug: 'raichu-alola', isRegional: true, region: 'alola', everstone: false },
        { slug: 'vulpix-alola', isRegional: true, region: 'alola', everstone: true },
        { slug: 'wooper-paldea', isRegional: true, region: 'paldea', everstone: false },
      ],
    },
    {
      name: 'G08 · Ditto lookup',
      cypher: `
        MATCH (p:Pokemon { isDitto: true })
        RETURN p.slug AS slug, p.canBreed AS canBreed, p.isGenderless AS isGenderless
      `,
      expected: [{ slug: 'ditto', canBreed: true, isGenderless: true }],
    },
    {
      name: 'G09 · Genderless & male-only targets',
      cypher: `
        MATCH (p:Pokemon) WHERE p.slug IN ["tandemaus", "tyrogue", "indeedee-male"]
        RETURN p.slug AS slug, p.canBeMale AS canBeMale, p.canBeFemale AS canBeFemale, p.isGenderless AS isGenderless
        ORDER BY slug
      `,
      expected: [
        { slug: 'indeedee-male', canBeMale: true, canBeFemale: false, isGenderless: false },
        { slug: 'tandemaus', canBeMale: false, canBeFemale: false, isGenderless: true },
        { slug: 'tyrogue', canBeMale: true, canBeFemale: false, isGenderless: false },
      ],
    },
    {
      name: 'G10 · Pichu Volt Tackle Light Ball exception vs Mirror Herb',
      cypher: `
        MATCH (p:Pokemon { slug: "pichu" })-[r:LEARNS_MOVE { slug_check: null }]->(m:Move)
        WHERE m.slug IN ["volt-tackle", "fake-out"]
        RETURN m.slug AS move, r.mirrorHerbTransferable AS mirrorHerb, r.specialItem AS specialItem
        ORDER BY move
      `.replace(' { slug_check: null }', ''),
      expected: [
        { move: 'fake-out', mirrorHerb: true, specialItem: null },
        { move: 'volt-tackle', mirrorHerb: false, specialItem: 'light-ball' },
      ],
    },
    {
      name: 'G11 · Hidden Ability lookup',
      cypher: `
        MATCH (p:Pokemon { slug: "scorbunny" })-[r:HAS_ABILITY]->(a:Ability)
        RETURN a.slug AS ability, r.slot AS slot, r.isHidden AS isHidden
        ORDER BY slot, ability
      `,
      expected: [
        { ability: 'blaze', slot: 1, isHidden: false },
        { ability: 'libero', slot: 3, isHidden: true },
      ],
    },
    {
      name: 'G12 · Hatch Booster abilities (exact 3)',
      cypher: `
        MATCH (a:Ability { isHatchBooster: true })
        RETURN a.slug AS slug, a.name AS name ORDER BY slug
      `,
      expected: [
        { slug: 'flame-body', name: 'Flame Body' },
        { slug: 'magma-armor', name: 'Magma Armor' },
        { slug: 'steam-engine', name: 'Steam Engine' },
      ],
    },
    {
      name: 'G13 · Nature lookup (Adamant, Modest, Bashful)',
      cypher: `
        MATCH (n:Nature) WHERE n.slug IN ["adamant", "modest", "bashful"]
        RETURN n.slug AS slug, n.increasedStat AS inc, n.decreasedStat AS dec, n.isNeutral AS isNeutral
        ORDER BY slug
      `,
      expected: [
        { slug: 'adamant', inc: 'attack', dec: 'special-attack', isNeutral: false },
        { slug: 'bashful', inc: null, dec: null, isNeutral: true },
        { slug: 'modest', inc: 'special-attack', dec: 'attack', isNeutral: false },
      ],
    },
    {
      name: 'G14 · Dimorphism female-only check (indeedee-female, oinkologne-female)',
      cypher: `
        MATCH (p:Pokemon) WHERE p.slug IN ["indeedee-female", "oinkologne-female"]
        RETURN p.slug AS slug, p.genderRate AS genderRate, p.canBeMale AS canBeMale, p.canBeFemale AS canBeFemale
        ORDER BY slug
      `,
      expected: [
        { slug: 'indeedee-female', genderRate: 8, canBeMale: false, canBeFemale: true },
        { slug: 'oinkologne-female', genderRate: 8, canBeMale: false, canBeFemale: true },
      ],
    },
    {
      name: 'G15 · Bloodmoon Ursaluna unbreedable check',
      cypher: `
        MATCH (p:Pokemon { slug: "ursaluna-bloodmoon" })-[:IN_EGG_GROUP]->(eg:EggGroup)
        RETURN p.slug AS slug, p.canBreed AS canBreed, eg.slug AS eggGroup
      `,
      expected: [{ slug: 'ursaluna-bloodmoon', canBreed: false, eggGroup: 'no-eggs' }],
    },
    {
      name: 'G16 · Manaphy / Phione zero phione -> manaphy evolution',
      cypher: `
        MATCH (a:Pokemon { slug: "phione" })-[e:EVOLVES_TO]->(b:Pokemon { slug: "manaphy" })
        RETURN a.slug AS from, b.slug AS to
      `,
      expected: [],
    },
    {
      name: 'G17 · Intentional empty result (Ditto Egg Moves)',
      cypher: `
        MATCH (p:Pokemon { isDitto: true })-[r:LEARNS_MOVE { isEggMove: true }]->(m:Move)
        RETURN m.slug AS move
      `,
      expected: [],
    },
    {
      name: 'G18 · 3-hop classic Egg Move chain across 3 EggGroups',
      cypher: `
        MATCH (t:Pokemon { slug: "charmander" })-[:LEARNS_MOVE { isEggMove: true }]->(m:Move { slug: "belly-drum" })
        WHERE t.canBreed = true AND t.canBeFemale = true
        MATCH (t)-[:IN_EGG_GROUP]->(eg1:EggGroup)<-[:IN_EGG_GROUP]-(b1:Pokemon)-[b1m:LEARNS_MOVE]->(m)
        WHERE eg1.slug <> "ditto" AND b1.slug <> t.slug
          AND b1.canBreed = true AND b1.canBeMale = true AND b1.canBeFemale = true
          AND (b1m.isEggMove = true OR b1m.canBeDirectDonor = true)
        WITH DISTINCT t, m, b1
        MATCH (b1)-[:IN_EGG_GROUP]->(eg2:EggGroup)<-[:IN_EGG_GROUP]-(b2:Pokemon)-[b2m:LEARNS_MOVE]->(m)
        WHERE eg2.slug <> "ditto" AND b2.slug <> b1.slug AND b2.slug <> t.slug
          AND b2.canBreed = true AND b2.canBeMale = true AND b2.canBeFemale = true
          AND (b2m.isEggMove = true OR b2m.canBeDirectDonor = true)
        WITH DISTINCT m, b1, b2
        MATCH (b2)-[:IN_EGG_GROUP]->(eg3:EggGroup)<-[:IN_EGG_GROUP]-(d:Pokemon)-[dm:LEARNS_MOVE]->(m)
        WHERE eg3.slug <> "ditto" AND d.slug <> b2.slug
          AND d.canBreed = true AND d.canBeMale = true AND dm.canBeDirectDonor = true
        RETURN DISTINCT b1.slug AS bridge1, b2.slug AS bridge2, d.slug AS donor
        ORDER BY bridge1, bridge2, donor LIMIT 5
      `,
      expected: 'nonEmpty',
    },
    {
      name: 'G19 · Toxel -> Toxtricity Amped vs Low-Key nature-dependent branching',
      cypher: `
        MATCH (s:Pokemon { slug: "toxel" })-[e:EVOLVES_TO]->(t:Pokemon)
        RETURN t.slug AS target, e.trigger AS trigger, e.minLevel AS minLevel, e.conditionNote AS conditionNote
        ORDER BY target
      `,
      expected: [
        {
          target: 'toxtricity-amped',
          trigger: 'level-up',
          minLevel: 30,
          conditionNote: 'Level up at Lv. 30+ (Nature-dependent form)',
        },
        {
          target: 'toxtricity-low-key',
          trigger: 'level-up',
          minLevel: 30,
          conditionNote: 'Level up at Lv. 30+ (Nature-dependent form)',
        },
      ],
    },
  ];

  it.each(goldenCases)('5. Golden Cypher parity: $name', ({ name, cypher, params, expected }) => {
    const nodeRows = rlStore.querySync(cypher, params as Record<string, never>);
    const wasmRows = queryWasm(wasmDb, cypher, params);
    expect(wasmRows).toEqual(nodeRows);
    if (expected === 'nonEmpty') {
      expect(nodeRows.length, `${name}: expected a non-empty result set`).toBeGreaterThan(0);
    } else if (expected !== undefined) {
      expect(nodeRows, `${name}: Node store rows do not match the expected fixture`).toEqual(expected);
    }
  });

  it('6. asserts every curated override edge exists in data/pokedex.rl with the override properties', () => {
    const overrides = JSON.parse(
      readFileSync(join(rootDir, 'tools', 'etl', 'overrides', 'regional-evolutions.json'), 'utf8')
    ) as RegionalOverridesFile;

    for (const ov of overrides.evolutionEdges) {
      const rows = rlStore.querySync<{
        trigger: string;
        minLevel: number | null;
        item: string | null;
        requiresTrade: boolean;
        requiresStone: boolean;
        requiresItem: boolean;
        requiresFriendship: boolean;
        timeOfDay: string | null;
        genderRequired: string | null;
        conditionNote: string | null;
      }>(
        `MATCH (a:Pokemon { slug: $from })-[e:EVOLVES_TO]->(b:Pokemon { slug: $to })
         RETURN e.trigger AS trigger, e.minLevel AS minLevel, e.item AS item,
           e.requiresTrade AS requiresTrade, e.requiresStone AS requiresStone,
           e.requiresItem AS requiresItem, e.requiresFriendship AS requiresFriendship,
           e.timeOfDay AS timeOfDay, e.genderRequired AS genderRequired,
           e.conditionNote AS conditionNote`,
        { from: ov.from, to: ov.to }
      );
      expect(
        rows.length,
        `Missing curated override edge ${ov.from}->${ov.to} in data/pokedex.rl`
      ).toBe(1);

      const edge = rows[0]!;
      const label = `override edge ${ov.from}->${ov.to}`;
      expect(edge.trigger, `${label}: trigger`).toBe(ov.trigger);
      expect(edge.minLevel, `${label}: minLevel`).toBe(ov.minLevel ?? null);
      expect(edge.item, `${label}: item`).toBe(ov.item ?? null);
      expect(edge.requiresTrade, `${label}: requiresTrade`).toBe(ov.requiresTrade);
      expect(edge.requiresStone, `${label}: requiresStone`).toBe(ov.requiresStone);
      expect(edge.requiresItem, `${label}: requiresItem`).toBe(
        ov.requiresStone ? true : ov.requiresItem
      );
      expect(edge.requiresFriendship, `${label}: requiresFriendship`).toBe(
        ov.requiresFriendship ?? false
      );
      expect(edge.timeOfDay, `${label}: timeOfDay`).toBe(ov.timeOfDay ?? null);
      expect(edge.genderRequired, `${label}: genderRequired`).toBe(ov.genderRequired ?? null);
      const noteKey = `${ov.from}->${ov.to}`;
      expect(edge.conditionNote, `${label}: conditionNote`).toBe(
        SPECIAL_CONDITION_NOTES[noteKey] ?? ov.conditionNote ?? null
      );
    }
  });

  it('7. enforces F0.4 lineage invariants: per-node firstBreedableStageSlug and sibling base sharing', () => {
    const pokeBySlug = new Map(payload.nodes.pokemon.map((p) => [String(p.slug), p]));

    for (const p of payload.nodes.pokemon) {
      const slug = String(p.slug);
      const breedable = p.firstBreedableStageSlug === null ? null : String(p.firstBreedableStageSlug);

      if (breedable !== null) {
        const target = pokeBySlug.get(breedable);
        expect(target, `${slug}: firstBreedableStageSlug must reference a :Pokemon`).toBeDefined();
        expect(
          target!.canBreed,
          `${slug}: firstBreedableStageSlug (${breedable}) must be breedable`
        ).toBe(true);
        expect(
          String(target!.baseStageSlug),
          `${slug}: firstBreedableStageSlug (${breedable}) must share its baseStageSlug`
        ).toBe(String(p.baseStageSlug));
      }
    }

    // F2: same-species sibling forms must share the required base/family.
    const bySlug = (slug: string) => pokeBySlug.get(slug);
    expect(String(bySlug('maushold-family-of-three')!.baseStageSlug)).toBe('tandemaus');
    expect(String(bySlug('maushold-family-of-four')!.baseStageSlug)).toBe('tandemaus');
    expect(String(bySlug('maushold-family-of-three')!.firstBreedableStageSlug)).toBe('tandemaus');
    expect(String(bySlug('maushold-family-of-four')!.firstBreedableStageSlug)).toBe('tandemaus');

    // F1: branching lines resolve per node, not by slug-sorted sibling luck.
    expect(String(bySlug('hitmonlee')!.firstBreedableStageSlug)).toBe('hitmonlee');
    expect(String(bySlug('hitmonchan')!.firstBreedableStageSlug)).toBe('hitmonchan');
    expect(String(bySlug('hitmontop')!.firstBreedableStageSlug)).toBe('hitmontop');
    expect(String(bySlug('toxtricity-amped')!.firstBreedableStageSlug)).toBe('toxtricity-amped');
    expect(String(bySlug('toxtricity-low-key')!.firstBreedableStageSlug)).toBe('toxtricity-low-key');

    // Linear lines keep the first breedable ancestor on the path (guard against
    // over-correcting every breedable node to itself).
    expect(String(bySlug('abomasnow')!.firstBreedableStageSlug)).toBe('snover');
    expect(String(bySlug('snover')!.firstBreedableStageSlug)).toBe('snover');
  });

  it('8. enforces F0.4 regional form flags for the Galarian legendary birds', () => {
    const pokeBySlug = new Map(payload.nodes.pokemon.map((p) => [String(p.slug), p]));
    for (const slug of ['articuno-galar', 'moltres-galar', 'zapdos-galar']) {
      const p = pokeBySlug.get(slug);
      expect(p, `${slug} must exist in the store`).toBeDefined();
      expect(p!.isRegional, `${slug}: isRegional`).toBe(true);
      expect(p!.region, `${slug}: region`).toBe('galar');
      // Not breedable, so an Everstone rule is not applicable.
      expect(p!.requiresEverstoneForForm, `${slug}: requiresEverstoneForForm`).toBe(false);
      expect(p!.firstBreedableStageSlug, `${slug}: unbreedable line`).toBeNull();
    }
  });

  it('9. enforces F0.4 zero non-English strings across the seed payload and generated catalog', () => {
    // Strict Gen 9 English-only perimeter: printable ASCII plus the canonical
    // accented characters used by English Pokemon names (e.g. "Flabebe") and the
    // gender symbols used by PokeAPI English display names.
    const allowed = /^[\x20-\x7E\u00e9\u2640\u2642\u2019]*$/;
    const offenders: string[] = [];

    const collect = (value: unknown, path: string): void => {
      if (typeof value === 'string') {
        if (!allowed.test(value)) offenders.push(`${path}: ${JSON.stringify(value)}`);
        return;
      }
      if (Array.isArray(value)) {
        value.forEach((v, i) => collect(v, `${path}[${i}]`));
        return;
      }
      if (value !== null && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) collect(v, `${path}.${k}`);
      }
    };
    collect(payload, 'payload');

    // The generated catalog carries every display name and alias too.
    const catalogPath = join(rootDir, 'packages', 'core', 'src', 'generated', 'catalog.ts');
    const catalogText = readFileSync(catalogPath, 'utf8');
    for (const line of catalogText.split('\n')) {
      if (!allowed.test(line)) offenders.push(`catalog.ts: ${JSON.stringify(line.slice(0, 120))}`);
    }

    expect(offenders, 'non-English or disallowed strings found').toEqual([]);
  });

  it('10. enforces F0.4 zero cross-label duplicate slugs', () => {
    const slugToLabels = new Map<string, string[]>();
    for (const [label, arr] of [
      ['Pokemon', payload.nodes.pokemon],
      ['EggGroup', payload.nodes.eggGroups],
      ['Move', payload.nodes.moves],
      ['Ability', payload.nodes.abilities],
      ['Nature', payload.nodes.natures],
    ] as const) {
      for (const node of arr) {
        const slug = String(node.slug);
        const labels = slugToLabels.get(slug) ?? [];
        labels.push(label);
        slugToLabels.set(slug, labels);
      }
    }

    const collisions = Array.from(slugToLabels.entries())
      .filter(([, labels]) => new Set(labels).size > 1)
      .map(([slug, labels]) => `${slug}: ${labels.join(', ')}`)
      .sort();
    // The single tolerated pair is `ditto`: the Ditto species (:Pokemon) and the
    // Ditto breeding group (:EggGroup) share their slug in upstream PokeAPI naming.
    // Any other cross-label collision would make slug-keyed entity resolution ambiguous.
    expect(collisions, 'slugs shared across node labels').toEqual(['ditto: Pokemon, EggGroup']);
  });
});
