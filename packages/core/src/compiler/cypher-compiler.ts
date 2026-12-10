import { getBreedingPlanSubMode, type BreederQueryIR } from '../contracts/query-ir.js';
import { dslStatToDbStat } from '../dsl/entity-resolver.js';
import { assertReadOnlyCypher } from './read-only-guard.js';

export interface CypherStepQuery {
  name: string;
  cypher: string;
  params: Record<string, unknown>;
}

export interface CompiledQueryPlan {
  intent: 'breeding_plan' | 'evolution_path' | 'egg_bridge';
  subMode: string;
  cypher: string;
  params: Record<string, unknown>;
  queries: CypherStepQuery[];
}

export class CompilerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompilerError';
  }
}

function pokemonProjection(alias: string): string {
  return `{
    slug: ${alias}.slug,
    speciesId: ${alias}.speciesId,
    name: ${alias}.name,
    genderRate: ${alias}.genderRate,
    canBeMale: ${alias}.canBeMale,
    canBeFemale: ${alias}.canBeFemale,
    isGenderless: ${alias}.isGenderless,
    isDitto: ${alias}.isDitto,
    isBaby: ${alias}.isBaby,
    canBreed: ${alias}.canBreed,
    hatchCycles: ${alias}.hatchCycles,
    baseStageSlug: ${alias}.baseStageSlug,
    firstBreedableStageSlug: ${alias}.firstBreedableStageSlug,
    requiresEverstoneForForm: ${alias}.requiresEverstoneForForm,
    isRegional: ${alias}.isRegional,
    region: ${alias}.region
  }`;
}

function evoEdgeProjection(alias: string, fromAlias: string, toAlias: string): string {
  return `{
    from: ${fromAlias}.slug,
    fromName: ${fromAlias}.name,
    to: ${toAlias}.slug,
    toName: ${toAlias}.name,
    trigger: ${alias}.trigger,
    minLevel: ${alias}.minLevel,
    item: ${alias}.item,
    requiresTrade: ${alias}.requiresTrade,
    requiresStone: ${alias}.requiresStone,
    requiresItem: ${alias}.requiresItem,
    requiresFriendship: ${alias}.requiresFriendship,
    timeOfDay: ${alias}.timeOfDay,
    genderRequired: ${alias}.genderRequired,
    conditionNote: ${alias}.conditionNote
  }`;
}

function finalizePlan(
  intent: CompiledQueryPlan['intent'],
  subMode: string,
  queries: CypherStepQuery[]
): CompiledQueryPlan {
  if (queries.length === 0) {
    throw new CompilerError(`No Cypher queries produced for ${intent}/${subMode}.`);
  }
  for (const q of queries) {
    assertReadOnlyCypher(q.cypher);
  }
  const primary = queries[0]!;
  return {
    intent,
    subMode,
    cypher: primary.cypher,
    params: primary.params,
    queries,
  };
}

function compileNatureQueries(ir: BreederQueryIR): CypherStepQuery[] {
  if (ir.entities.nature) {
    return [
      {
        name: 'nature_by_slug',
        cypher: `
MATCH (n:Nature { slug: $nature })
RETURN n.slug AS slug, n.name AS name, n.increasedStat AS increasedStat, n.decreasedStat AS decreasedStat, n.isNeutral AS isNeutral
        `.trim(),
        params: { nature: ir.entities.nature },
      },
    ];
  }

  const predicates: string[] = [];
  const params: Record<string, unknown> = {};
  if (ir.entities.natureUp) {
    predicates.push('n.increasedStat = $natureUp');
    params.natureUp = dslStatToDbStat(ir.entities.natureUp);
  }
  if (ir.entities.natureDown) {
    predicates.push('n.decreasedStat = $natureDown');
    params.natureDown = dslStatToDbStat(ir.entities.natureDown);
  }
  const whereClause = predicates.length > 0 ? `WHERE ${predicates.join(' AND ')}` : '';
  return [
    {
      name: 'nature_by_stats',
      cypher: `
MATCH (n:Nature)
${whereClause}
RETURN n.slug AS slug, n.name AS name, n.increasedStat AS increasedStat, n.decreasedStat AS decreasedStat, n.isNeutral AS isNeutral
ORDER BY n.slug
      `.trim(),
      params,
    },
  ];
}

function compileExcludedFamiliesQuery(excludedFamilies: string[]): CypherStepQuery | null {
  if (excludedFamilies.length === 0) return null;
  return {
    name: 'resolve_excluded_families',
    cypher: `
MATCH (ex:Pokemon)
WHERE ex.slug IN $excludedInput OR ex.baseStageSlug IN $excludedInput
RETURN DISTINCT ex.baseStageSlug AS baseStageSlug
ORDER BY baseStageSlug
    `.trim(),
    params: { excludedInput: excludedFamilies },
  };
}

/**
 * Compiles a canonical BreederQueryIR into a strictly read-only parameterized Cypher 25 query plan.
 */
export function compileQueryToCypher(ir: BreederQueryIR): CompiledQueryPlan {
  if (ir.intent === 'abstain') {
    throw new CompilerError('intent "abstain" must short-circuit before Cypher compilation.');
  }

  const queries: CypherStepQuery[] = [];
  const exQuery = compileExcludedFamiliesQuery(ir.constraints.excludedFamilies);

  if (ir.intent === 'egg_bridge') {
    if (!ir.entities.groupA || !ir.entities.groupB) {
      throw new CompilerError('egg_bridge requires both groupA and groupB.');
    }
    queries.push({
      name: 'egg_bridge_candidates',
      cypher: `
MATCH (p:Pokemon)-[:IN_EGG_GROUP]->(ga:EggGroup { slug: $groupA })
MATCH (p)-[:IN_EGG_GROUP]->(gb:EggGroup { slug: $groupB })
WHERE p.canBreed = true AND ga.slug <> "ditto" AND gb.slug <> "ditto"
RETURN ${pokemonProjection('p')} AS pokemon,
       ga.slug AS groupASlug, ga.name AS groupAName,
       gb.slug AS groupBSlug, gb.name AS groupBName
ORDER BY p.speciesId, p.slug
      `.trim(),
      params: {
        groupA: ir.entities.groupA,
        groupB: ir.entities.groupB,
      },
    });
    queries.push({
      name: 'family_evolutions',
      cypher: `
MATCH (p:Pokemon)-[:IN_EGG_GROUP]->(:EggGroup { slug: $groupA })
MATCH (p)-[:IN_EGG_GROUP]->(:EggGroup { slug: $groupB })
WHERE p.canBreed = true
MATCH (root:Pokemon { slug: p.baseStageSlug })
OPTIONAL MATCH (root)-[e1:EVOLVES_TO]->(s1:Pokemon)
OPTIONAL MATCH (s1)-[e2:EVOLVES_TO]->(s2:Pokemon)
RETURN DISTINCT root.slug AS baseSlug,
       ${evoEdgeProjection('e1', 'root', 's1')} AS edge1,
       ${evoEdgeProjection('e2', 's1', 's2')} AS edge2
ORDER BY baseSlug, edge1.from, edge1.to, edge2.from, edge2.to
      `.trim(),
      params: { groupA: ir.entities.groupA, groupB: ir.entities.groupB },
    });
    if (exQuery) queries.push(exQuery);
    return finalizePlan('egg_bridge', 'egg_bridge', queries);
  }

  if (ir.intent === 'evolution_path') {
    const { fromPokemon, toPokemon } = ir.entities;
    if (!fromPokemon && !toPokemon) {
      throw new CompilerError('evolution_path requires at least one of fromPokemon or toPokemon.');
    }
    const edgeFilter = (alias: string) => {
      const clauses: string[] = [];
      if (ir.constraints.forbidTrade) clauses.push(`${alias}.requiresTrade = false`);
      if (ir.constraints.forbidEvoItems) clauses.push(`${alias}.requiresItem = false`);
      return clauses;
    };

    const matchAnchor = (startVar: string, endVar: string) => {
      const whereParts: string[] = [];
      if (fromPokemon) whereParts.push(`${startVar}.slug = $fromPokemon`);
      if (toPokemon) whereParts.push(`${endVar}.slug = $toPokemon`);
      return whereParts;
    };

    const p1Where = [...matchAnchor('n0', 'n1'), ...edgeFilter('e1')];
    const p2Where = [...matchAnchor('n0', 'n2'), ...edgeFilter('e1'), ...edgeFilter('e2')];
    const p3Where = [
      ...matchAnchor('n0', 'n3'),
      ...edgeFilter('e1'),
      ...edgeFilter('e2'),
      ...edgeFilter('e3'),
    ];

    const params: Record<string, unknown> = {};
    if (fromPokemon) params.fromPokemon = fromPokemon;
    if (toPokemon) params.toPokemon = toPokemon;

    queries.push(
      {
        name: 'evo_1_step',
        cypher: `
MATCH (n0:Pokemon)-[e1:EVOLVES_TO]->(n1:Pokemon)
WHERE ${p1Where.join(' AND ')}
RETURN [${pokemonProjection('n0')}, ${pokemonProjection('n1')}] AS pathNodes,
       [${evoEdgeProjection('e1', 'n0', 'n1')}] AS pathEdges,
       n0.slug AS path0Slug, n1.slug AS path1Slug
ORDER BY path0Slug, path1Slug
        `.trim(),
        params,
      },
      {
        name: 'evo_2_step',
        cypher: `
MATCH (n0:Pokemon)-[e1:EVOLVES_TO]->(n1:Pokemon)-[e2:EVOLVES_TO]->(n2:Pokemon)
WHERE ${p2Where.join(' AND ')}
RETURN [${pokemonProjection('n0')}, ${pokemonProjection('n1')}, ${pokemonProjection('n2')}] AS pathNodes,
       [${evoEdgeProjection('e1', 'n0', 'n1')}, ${evoEdgeProjection('e2', 'n1', 'n2')}] AS pathEdges,
       n0.slug AS path0Slug, n1.slug AS path1Slug, n2.slug AS path2Slug
ORDER BY path0Slug, path1Slug, path2Slug
        `.trim(),
        params,
      },
      {
        name: 'evo_3_step',
        cypher: `
MATCH (n0:Pokemon)-[e1:EVOLVES_TO]->(n1:Pokemon)-[e2:EVOLVES_TO]->(n2:Pokemon)-[e3:EVOLVES_TO]->(n3:Pokemon)
WHERE ${p3Where.join(' AND ')}
RETURN [${pokemonProjection('n0')}, ${pokemonProjection('n1')}, ${pokemonProjection('n2')}, ${pokemonProjection('n3')}] AS pathNodes,
       [${evoEdgeProjection('e1', 'n0', 'n1')}, ${evoEdgeProjection('e2', 'n1', 'n2')}, ${evoEdgeProjection('e3', 'n2', 'n3')}] AS pathEdges,
       n0.slug AS path0Slug, n1.slug AS path1Slug, n2.slug AS path2Slug, n3.slug AS path3Slug
ORDER BY path0Slug, path1Slug, path2Slug, path3Slug
        `.trim(),
        params,
      }
    );
    if (exQuery) queries.push(exQuery);
    return finalizePlan('evolution_path', 'evolution_path', queries);
  }

  // intent === 'breeding_plan'
  const subMode = getBreedingPlanSubMode(ir);

  if (subMode === 'nature_lookup') {
    queries.push(...compileNatureQueries(ir));
    return finalizePlan('breeding_plan', subMode, queries);
  }

  if (subMode === 'hatch_booster') {
    queries.push({
      name: 'hatch_booster_candidates',
      cypher: `
MATCH (p:Pokemon)-[ha:HAS_ABILITY]->(a:Ability { isHatchBooster: true })
RETURN ${pokemonProjection('p')} AS pokemon,
       a.slug AS abilitySlug, a.name AS abilityName, ha.isHidden AS isHidden
ORDER BY p.speciesId, p.slug
      `.trim(),
      params: {},
    });
    queries.push({
      name: 'hatch_booster_evolutions',
      cypher: `
MATCH (p:Pokemon)-[:HAS_ABILITY]->(:Ability { isHatchBooster: true })
MATCH (root:Pokemon { slug: p.baseStageSlug })
OPTIONAL MATCH (root)-[e1:EVOLVES_TO]->(s1:Pokemon)
OPTIONAL MATCH (s1)-[e2:EVOLVES_TO]->(s2:Pokemon)
RETURN DISTINCT root.slug AS baseSlug,
       ${evoEdgeProjection('e1', 'root', 's1')} AS edge1,
       ${evoEdgeProjection('e2', 's1', 's2')} AS edge2
ORDER BY baseSlug, edge1.from, edge1.to, edge2.from, edge2.to
      `.trim(),
      params: {},
    });
    if (exQuery) queries.push(exQuery);
    return finalizePlan('breeding_plan', subMode, queries);
  }

  // subMode === 'target_plan'
  const targetSlug = ir.entities.targetPokemon;
  if (!targetSlug) {
    throw new CompilerError('breeding_plan target_plan requires targetPokemon.');
  }

  if (ir.entities.partnerPokemon) {
    queries.push({
      name: 'partner_compat',
      cypher: `
MATCH (t:Pokemon { slug: $target }), (p:Pokemon { slug: $partner })
OPTIONAL MATCH (tb:Pokemon { slug: t.firstBreedableStageSlug })
OPTIONAL MATCH (pb:Pokemon { slug: p.firstBreedableStageSlug })
OPTIONAL MATCH (tb)-[:IN_EGG_GROUP]->(eg:EggGroup)<-[:IN_EGG_GROUP]-(pb)
RETURN ${pokemonProjection('t')} AS target,
       ${pokemonProjection('p')} AS partner,
       ${pokemonProjection('tb')} AS targetBreedable,
       ${pokemonProjection('pb')} AS partnerBreedable,
       eg.slug AS sharedGroupSlug,
       eg.name AS sharedGroupName
      `.trim(),
      params: {
        target: targetSlug,
        partner: ir.entities.partnerPokemon,
      },
    });
    queries.push({
      name: 'all_evolutions',
      cypher: `
MATCH (a:Pokemon)-[e:EVOLVES_TO]->(b:Pokemon)
RETURN ${evoEdgeProjection('e', 'a', 'b')} AS edge
ORDER BY edge.from, edge.to
      `.trim(),
      params: {},
    });
    return finalizePlan('breeding_plan', 'partner_compat', queries);
  }

  // Target info + breedable stage + optional move metadata + optional ability + optional nature
  queries.push({
    name: 'target_context',
    cypher: `
MATCH (t:Pokemon { slug: $target })
OPTIONAL MATCH (base:Pokemon { slug: t.baseStageSlug })
OPTIONAL MATCH (breed:Pokemon { slug: t.firstBreedableStageSlug })
OPTIONAL MATCH (breed)-[:IN_EGG_GROUP]->(eg:EggGroup)
RETURN ${pokemonProjection('t')} AS target,
       ${pokemonProjection('base')} AS basePokemon,
       ${pokemonProjection('breed')} AS breedablePokemon,
       eg.slug AS eggGroupSlug,
       eg.name AS eggGroupName
    `.trim(),
    params: { target: targetSlug },
  });

  if (ir.entities.ability) {
    queries.push({
      name: 'target_abilities',
      cypher: `
MATCH (t:Pokemon { slug: $target })-[ha:HAS_ABILITY]->(a:Ability)
RETURN a.slug AS slug, a.name AS name, ha.slot AS slot, ha.isHidden AS isHidden
ORDER BY ha.slot, a.slug
      `.trim(),
      params: { target: targetSlug },
    });
    queries.push({
      name: 'line_abilities',
      cypher: `
MATCH (t:Pokemon { slug: $target })
MATCH (p:Pokemon)-[ha:HAS_ABILITY]->(a:Ability)
WHERE p.baseStageSlug = t.baseStageSlug
RETURN p.slug AS pokemonSlug, a.slug AS slug, a.name AS name, ha.slot AS slot, ha.isHidden AS isHidden
ORDER BY p.slug, ha.slot, a.slug
      `.trim(),
      params: { target: targetSlug },
    });
  }

  if (ir.entities.nature || ir.entities.natureUp || ir.entities.natureDown) {
    queries.push(...compileNatureQueries(ir));
  }

  if (ir.entities.move) {
    const moveSlug = ir.entities.move;

    // Inspect target / baseStage / line learnset for the requested move
    queries.push({
      name: 'target_move_info',
      cypher: `
MATCH (t:Pokemon { slug: $target }), (m:Move { slug: $move })
OPTIONAL MATCH (base:Pokemon { slug: t.baseStageSlug })-[bm:LEARNS_MOVE]->(m)
OPTIONAL MATCH (t)-[tm:LEARNS_MOVE]->(m)
RETURN m.slug AS moveSlug, m.name AS moveName,
       bm.isEggMove AS baseIsEggMove,
       bm.canBeDirectDonor AS baseCanBeDirectDonor,
       bm.bestDirectMethod AS baseBestDirectMethod,
       bm.learnLevel AS baseLearnLevel,
       bm.mirrorHerbTransferable AS baseMirrorHerbTransferable,
       bm.specialItem AS baseSpecialItem,
       tm.isEggMove AS targetIsEggMove,
       tm.canBeDirectDonor AS targetCanBeDirectDonor,
       tm.bestDirectMethod AS targetBestDirectMethod,
       tm.learnLevel AS targetLearnLevel,
       tm.mirrorHerbTransferable AS targetMirrorHerbTransferable,
       tm.specialItem AS targetSpecialItem
      `.trim(),
      params: { target: targetSlug, move: moveSlug },
    });

    // Native line learnset (same baseStageSlug, canBeDirectDonor = true)
    queries.push({
      name: 'native_line_learners',
      cypher: `
MATCH (t:Pokemon { slug: $target }), (d:Pokemon)-[dm:LEARNS_MOVE]->(m:Move { slug: $move })
WHERE d.baseStageSlug = t.baseStageSlug AND dm.canBeDirectDonor = true
RETURN ${pokemonProjection('d')} AS donor,
       dm.bestDirectMethod AS bestDirectMethod,
       dm.learnLevel AS learnLevel,
       dm.specialItem AS specialItem
      `.trim(),
      params: { target: targetSlug, move: moveSlug },
    });

    // Mirror Herb donors (0 breeding hops, any Strict SV direct donor)
    if (ir.constraints.allowMirrorHerb) {
      queries.push({
        name: 'mirror_herb_donors',
        cypher: `
MATCH (t:Pokemon { slug: $target }), (d:Pokemon)-[dm:LEARNS_MOVE]->(m:Move { slug: $move })
WHERE dm.canBeDirectDonor = true AND d.slug <> t.baseStageSlug AND d.slug <> t.slug
RETURN ${pokemonProjection('d')} AS donor,
       dm.bestDirectMethod AS bestDirectMethod,
       dm.learnLevel AS learnLevel,
       dm.specialItem AS specialItem
        `.trim(),
        params: { target: targetSlug, move: moveSlug },
      });
    }

    // 1-hop classic breeding donors
    queries.push({
      name: 'classic_1_hop',
      cypher: `
MATCH (t:Pokemon { slug: $target }), (m:Move { slug: $move })
MATCH (b:Pokemon { slug: t.firstBreedableStageSlug })-[:IN_EGG_GROUP]->(eg1:EggGroup)<-[:IN_EGG_GROUP]-(d:Pokemon)-[dm:LEARNS_MOVE]->(m)
WHERE eg1.slug <> "ditto" AND d.slug <> b.slug
  AND b.canBreed = true AND b.canBeFemale = true
  AND d.canBreed = true AND d.canBeMale = true AND dm.canBeDirectDonor = true
RETURN ${pokemonProjection('d')} AS donor,
       dm.bestDirectMethod AS bestDirectMethod,
       dm.learnLevel AS learnLevel,
       dm.specialItem AS specialItem,
       eg1.slug AS eg1Slug, eg1.name AS eg1Name
ORDER BY donor.speciesId, donor.slug, eg1Slug
      `.trim(),
      params: { target: targetSlug, move: moveSlug },
    });

    if (ir.constraints.maxHops >= 2) {
      queries.push({
        name: 'classic_2_hop',
        cypher: `
MATCH (t:Pokemon { slug: $target }), (m:Move { slug: $move })
MATCH (b:Pokemon { slug: t.firstBreedableStageSlug })-[:IN_EGG_GROUP]->(eg1:EggGroup)<-[:IN_EGG_GROUP]-(b1:Pokemon)-[b1m:LEARNS_MOVE]->(m)
WHERE eg1.slug <> "ditto" AND b1.slug <> b.slug AND b1.baseStageSlug <> t.baseStageSlug
  AND b.canBreed = true AND b.canBeFemale = true
  AND b1.canBreed = true AND b1.canBeMale = true AND b1.canBeFemale = true
  AND (b1m.isEggMove = true OR b1m.canBeDirectDonor = true)
WITH DISTINCT b, m, b1, eg1
MATCH (b1)-[:IN_EGG_GROUP]->(eg2:EggGroup)<-[:IN_EGG_GROUP]-(d:Pokemon)-[dm:LEARNS_MOVE]->(m)
WHERE eg2.slug <> "ditto" AND d.slug <> b1.slug AND d.slug <> b.slug AND d.baseStageSlug <> b1.baseStageSlug
  AND d.canBreed = true AND d.canBeMale = true AND dm.canBeDirectDonor = true
RETURN ${pokemonProjection('b1')} AS bridge1,
       ${pokemonProjection('d')} AS donor,
       dm.bestDirectMethod AS bestDirectMethod,
       dm.learnLevel AS learnLevel,
       dm.specialItem AS specialItem,
       eg1.slug AS eg1Slug, eg1.name AS eg1Name,
       eg2.slug AS eg2Slug, eg2.name AS eg2Name
ORDER BY donor.speciesId, donor.slug, bridge1.speciesId, bridge1.slug, eg1Slug, eg2Slug
        `.trim(),
        params: { target: targetSlug, move: moveSlug },
      });
    }

    if (ir.constraints.maxHops >= 3) {
      queries.push({
        name: 'classic_3_hop',
        cypher: `
MATCH (t:Pokemon { slug: $target }), (m:Move { slug: $move })
MATCH (b:Pokemon { slug: t.firstBreedableStageSlug })-[:IN_EGG_GROUP]->(eg1:EggGroup)<-[:IN_EGG_GROUP]-(b1:Pokemon)-[b1m:LEARNS_MOVE]->(m)
WHERE eg1.slug <> "ditto" AND b1.slug <> b.slug AND b1.baseStageSlug <> t.baseStageSlug
  AND b.canBreed = true AND b.canBeFemale = true
  AND b1.canBreed = true AND b1.canBeMale = true AND b1.canBeFemale = true
  AND (b1m.isEggMove = true OR b1m.canBeDirectDonor = true)
WITH DISTINCT b, m, b1, eg1
MATCH (b1)-[:IN_EGG_GROUP]->(eg2:EggGroup)<-[:IN_EGG_GROUP]-(b2:Pokemon)-[b2m:LEARNS_MOVE]->(m)
WHERE eg2.slug <> "ditto" AND b2.slug <> b1.slug AND b2.slug <> b.slug AND b2.baseStageSlug <> b1.baseStageSlug
  AND b2.canBreed = true AND b2.canBeMale = true AND b2.canBeFemale = true
  AND (b2m.isEggMove = true OR b2m.canBeDirectDonor = true)
WITH DISTINCT b, m, b1, b2, eg1, eg2
MATCH (b2)-[:IN_EGG_GROUP]->(eg3:EggGroup)<-[:IN_EGG_GROUP]-(d:Pokemon)-[dm:LEARNS_MOVE]->(m)
WHERE eg3.slug <> "ditto" AND d.slug <> b2.slug AND d.slug <> b1.slug AND d.slug <> b.slug AND d.baseStageSlug <> b2.baseStageSlug
  AND d.canBreed = true AND d.canBeMale = true AND dm.canBeDirectDonor = true
  AND NOT d.baseStageSlug IN $excludeDonors
RETURN ${pokemonProjection('b1')} AS bridge1,
       ${pokemonProjection('b2')} AS bridge2,
       ${pokemonProjection('d')} AS donor,
       dm.bestDirectMethod AS bestDirectMethod,
       dm.learnLevel AS learnLevel,
       dm.specialItem AS specialItem,
       eg1.slug AS eg1Slug, eg1.name AS eg1Name,
       eg2.slug AS eg2Slug, eg2.name AS eg2Name,
       eg3.slug AS eg3Slug, eg3.name AS eg3Name
ORDER BY donor.speciesId, donor.slug, bridge2.speciesId, bridge2.slug, bridge1.speciesId, bridge1.slug, eg1Slug, eg2Slug, eg3Slug
        `.trim(),
        params: { target: targetSlug, move: moveSlug, excludeDonors: [] },
      });
    }

    // Fetch evolution edges for all Strict SV species so chain evolutionary friction
    // and Baby Pokemon unlock edges are computed cleanly without unbounded path queries.
    queries.push({
      name: 'all_evolutions',
      cypher: `
MATCH (a:Pokemon)-[e:EVOLVES_TO]->(b:Pokemon)
RETURN ${evoEdgeProjection('e', 'a', 'b')} AS edge
ORDER BY edge.from, edge.to
      `.trim(),
      params: {},
    });
  } else {
    // Direct plan without move: still fetch evolution edges for Baby unlock (e.g., Pichu -> Pikachu)
    queries.push({
      name: 'all_evolutions',
      cypher: `
MATCH (a:Pokemon)-[e:EVOLVES_TO]->(b:Pokemon)
RETURN ${evoEdgeProjection('e', 'a', 'b')} AS edge
ORDER BY edge.from, edge.to
      `.trim(),
      params: {},
    });
  }

  if (exQuery) queries.push(exQuery);
  return finalizePlan('breeding_plan', subMode, queries);
}
