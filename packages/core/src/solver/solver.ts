import type { GraphRunner } from '../contracts/seed.js';
import type { BreederQueryIR } from '../contracts/query-ir.js';
import type {
  BreedingAcquireMethod,
  EvolutionEdgeInfo,
  PokemonSnapshot,
  RankedBreedingPlanSolution,
  RankedEggBridgeSolution,
  RankedEvolutionPathSolution,
  RankedSolution,
  SolveResponse,
} from '../contracts/solver-types.js';
import { compileQueryToCypher, type CypherStepQuery } from '../compiler/cypher-compiler.js';
import { getCanonicalEntityName } from '../dsl/entity-resolver.js';
import { buildBrainTop1Payload } from './brain-payload.js';
import { rankAndDeduplicate } from './dedup.js';
import {
  buildBreedingMoveSortKey,
  buildEggBridgeSortKey,
  buildEvolutionPathSortKey,
  buildHatchBoosterSortKey,
  findBestEvolutionChain,
} from './ranking.js';

interface NatureRow {
  slug: string;
  name: string;
  increasedStat: string | null;
  decreasedStat: string | null;
  isNeutral: boolean;
}

interface AbilityRow {
  slug: string;
  name: string;
  slot: number;
  isHidden: boolean;
}

interface LineAbilityRow extends AbilityRow {
  pokemonSlug: string;
}

function resolveParentAbilityName(
  qMap: Map<string, Record<string, unknown>[]>,
  parentSlug: string,
  abilityResult: RankedBreedingPlanSolution['abilityResult']
): string | undefined {
  if (!abilityResult) return undefined;
  const rows = (qMap.get('line_abilities') ?? []) as unknown as LineAbilityRow[];
  const parentRows = rows.filter((r) => r.pokemonSlug === parentSlug);
  if (parentRows.length === 0) return undefined;
  if (abilityResult.isHidden) {
    return parentRows.find((r) => r.isHidden)?.name;
  }
  return parentRows.find((r) => !r.isHidden && r.slot === abilityResult.slot)?.name;
}

function buildEmptyResponse(
  intent: SolveResponse['intent'],
  ir: BreederQueryIR,
  emptyReason: string
): SolveResponse {
  const partial: Omit<SolveResponse, 'brainPayload'> = {
    intent,
    status: 'empty',
    total_solutions: 0,
    solutions: [],
    emptyReason,
  };
  return {
    ...partial,
    brainPayload: buildBrainTop1Payload(partial, ir),
  };
}

function buildOkResponse(
  intent: SolveResponse['intent'],
  ir: BreederQueryIR,
  solutions: RankedSolution[]
): SolveResponse {
  const partial: Omit<SolveResponse, 'brainPayload'> = {
    intent,
    status: 'ok',
    total_solutions: solutions.length,
    solutions,
  };
  return {
    ...partial,
    brainPayload: buildBrainTop1Payload(partial, ir),
  };
}

function appendDomainNotes(params: {
  notes: string[];
  ir: BreederQueryIR;
  target?: PokemonSnapshot;
  breedableTarget?: PokemonSnapshot;
  partner?: PokemonSnapshot;
  donor?: PokemonSnapshot;
  bridges?: PokemonSnapshot[];
  abilityResult?: RankedBreedingPlanSolution['abilityResult'];
  parentAbilityName?: string;
  natureResult?: RankedBreedingPlanSolution['natureResult'];
  hatchSteps?: number;
  usesDitto?: boolean;
  includeHatchNote?: boolean;
}): void {
  const {
    notes,
    ir,
    target,
    breedableTarget,
    partner,
    donor,
    bridges,
    abilityResult,
    parentAbilityName,
    natureResult,
    hatchSteps,
    usesDitto,
    includeHatchNote,
  } = params;

  if (abilityResult) {
    const breedParent = breedableTarget ?? target;
    const isMonoMaleOrGenderless = Boolean(
      breedParent && (breedParent.isGenderless || !breedParent.canBeFemale)
    );
    const parentName = breedParent?.name ?? donor?.name ?? target?.name ?? '';
    const abilityDesc =
      parentAbilityName && parentAbilityName !== abilityResult.name
        ? `${parentAbilityName} (producing ${abilityResult.name} on ${target?.name ?? 'offspring'})`
        : abilityResult.name;

    if (abilityResult.isHidden) {
      if (isMonoMaleOrGenderless) {
        const prefix = breedParent?.isGenderless ? 'Genderless' : 'Male-only';
        notes.push(
          `Hidden Ability rule: ${prefix} parent ${parentName} paired with Ditto must already have ${abilityDesc} (60% pass rate).`
        );
      } else {
        notes.push(
          `Hidden Ability rule: Mother ${parentName} (or non-Ditto parent paired with Ditto) must already have ${abilityDesc} (60% pass rate).`
        );
      }
    } else if (abilityResult.hasAlternateRegularSlot) {
      if (isMonoMaleOrGenderless) {
        const prefix = breedParent?.isGenderless ? 'Genderless' : 'Male-only';
        notes.push(
          `Regular Ability rule: ${prefix} parent ${parentName} paired with Ditto passes its regular slot (${abilityDesc}) at ~80%, with ~20% chance for the alternate regular slot.`
        );
      } else {
        notes.push(
          `Regular Ability rule: Mother (or non-Ditto parent paired with Ditto) passes its regular slot (${abilityDesc}) at ~80%, with ~20% chance for the alternate regular slot.`
        );
      }
    } else {
      if (isMonoMaleOrGenderless) {
        const prefix = breedParent?.isGenderless ? 'Genderless' : 'Male-only';
        notes.push(
          `Ability rule: ${prefix} parent ${parentName} paired with Ditto passes ${abilityDesc} reliably.`
        );
      } else {
        notes.push(
          `Ability rule: Mother (or non-Ditto parent paired with Ditto) passes ${abilityDesc} reliably.`
        );
      }
    }
  }

  if (natureResult) {
    notes.push(
      `Nature rule: Equip an Everstone on the parent (or Ditto) with ${natureResult.name} nature to pass it 100%; Nature Mints do not change inherited nature.`
    );
  } else if (ir.entities.natureUp || ir.entities.natureDown) {
    notes.push(
      'Nature rule: Equip an Everstone on a parent (or Ditto) with the desired nature; Nature Mints do not change inherited nature.'
    );
  }

  const regionalParents = [target, breedableTarget, partner, donor, ...(bridges ?? [])].filter(
    (p): p is PokemonSnapshot => Boolean(p && p.requiresEverstoneForForm)
  );
  if (regionalParents.length > 0) {
    const uniqueNames = Array.from(new Set(regionalParents.map((p) => p.name)));
    notes.push(
      `Regional Everstone rule: ${uniqueNames.join(', ')} must hold an Everstone while breeding in Paldea or eggs hatch into the standard form.`
    );
  }

  if (usesDitto) {
    notes.push('Ditto pairing: Offspring hatches as the non-Ditto parent\'s base species.');
  }

  if (includeHatchNote && hatchSteps && hatchSteps > 0) {
    const boosted = Math.floor(hatchSteps / 2);
    notes.push(
      `Hatch time: ~${hatchSteps.toLocaleString('en-US')} steps (~${boosted.toLocaleString('en-US')} steps with a Flame Body / Magma Armor / Steam Engine Pokémon in party).`
    );
  }
}

/**
 * Queries whose donors already dominate any 3-hop donor from the same evolutionary
 * family. `hopCount` is the primary ranking key and `dedupKey` for egg-move chains is
 * `donor.baseStageSlug`, so a 3-hop candidate can never outrank a 0/1/2-hop candidate
 * for the same family. Feeding these families back as an exclusion keeps the 3-hop
 * enumeration bounded on wide moves (e.g. Surf/Outrage) without changing the result.
 */
const LOWER_HOP_DONOR_QUERIES = [
  'native_line_learners',
  'mirror_herb_donors',
  'classic_1_hop',
  'classic_2_hop',
] as const;

async function execQueryMap(
  runner: GraphRunner,
  queries: readonly CypherStepQuery[]
): Promise<Map<string, Record<string, unknown>[]>> {
  const results = new Map<string, Record<string, unknown>[]>();
  for (const q of queries) {
    let params = q.params;
    if (q.name === 'classic_3_hop') {
      const excludeDonors = new Set<string>();
      for (const name of LOWER_HOP_DONOR_QUERIES) {
        for (const row of results.get(name) ?? []) {
          const donor = row.donor as { baseStageSlug?: string } | undefined;
          if (donor?.baseStageSlug) excludeDonors.add(donor.baseStageSlug);
        }
      }
      params = { ...q.params, excludeDonors: [...excludeDonors] };
    }
    const rows = await runner.query<Record<string, unknown>>(q.cypher, params);
    results.set(q.name, rows);
  }
  return results;
}

function extractExcludedSet(queryMap: Map<string, Record<string, unknown>[]>): Set<string> {
  const rows = queryMap.get('resolve_excluded_families') ?? [];
  const set = new Set<string>();
  for (const r of rows) {
    if (typeof r.baseStageSlug === 'string') {
      set.add(r.baseStageSlug);
    }
  }
  return set;
}

function extractEdgesFromOptionalRows(
  rows: Record<string, unknown>[]
): Map<string, EvolutionEdgeInfo[]> {
  const byBase = new Map<string, EvolutionEdgeInfo[]>();
  for (const r of rows) {
    const baseSlug = typeof r.baseSlug === 'string' ? r.baseSlug : null;
    if (!baseSlug) continue;
    let list = byBase.get(baseSlug);
    if (!list) {
      list = [];
      byBase.set(baseSlug, list);
    }
    for (const key of ['edge1', 'edge2']) {
      const e = r[key] as EvolutionEdgeInfo | null | undefined;
      if (e && typeof e.from === 'string' && typeof e.to === 'string') {
        if (!list.some((x) => x.from === e.from && x.to === e.to && x.trigger === e.trigger)) {
          list.push(e);
        }
      }
    }
  }
  return byBase;
}

/**
 * Executes a compiled BreederQueryIR against a read-only GraphRunner and returns
 * a deterministic, deduplicated, ranked SolveResponse (`CORE.3-R`).
 */
export async function solveBreederQuery(
  ir: BreederQueryIR,
  runner: GraphRunner
): Promise<SolveResponse> {
  const plan = compileQueryToCypher(ir);
  const qMap = await execQueryMap(runner, plan.queries);
  const excludedBaseSlugs = extractExcludedSet(qMap);

  if (ir.intent === 'egg_bridge') {
    const rows = qMap.get('egg_bridge_candidates') ?? [];
    const familyEdges = extractEdgesFromOptionalRows(qMap.get('family_evolutions') ?? []);
    const candidates: RankedEggBridgeSolution[] = [];

    for (const row of rows) {
      const bridge = row.pokemon as PokemonSnapshot;
      if (excludedBaseSlugs.has(bridge.baseStageSlug)) continue;
      if (bridge.isDitto) continue;

      const edges = familyEdges.get(bridge.baseStageSlug) ?? [];
      const reqEvos = findBestEvolutionChain(bridge.baseStageSlug, bridge.slug, edges, {
        forbidTrade: ir.constraints.forbidTrade,
        forbidEvoItems: ir.constraints.forbidEvoItems,
      });
      if (reqEvos === null) continue;

      const bidirectional = bridge.canBeMale && bridge.canBeFemale;
      const hatchSteps = bridge.hatchCycles * 128;
      const notes: string[] = [
        bidirectional
          ? `Bidirectional bridge: can act as female to receive an Egg Move from ${String(row.groupAName)}, then male offspring passes it into ${String(row.groupBName)}.`
          : `One-way bridge only (${bridge.canBeMale ? 'male only' : 'female only'}): cannot flip breeding polarity across both Egg Groups.`,
      ];
      appendDomainNotes({ notes, ir, target: bridge, hatchSteps, includeHatchNote: true });

      candidates.push({
        kind: 'egg_bridge',
        dedupKey: bridge.baseStageSlug,
        groupA: { slug: String(row.groupASlug), name: String(row.groupAName) },
        groupB: { slug: String(row.groupBSlug), name: String(row.groupBName) },
        bridge,
        bidirectional,
        requiredEvolutions: reqEvos,
        hatchSteps,
        sortKey: buildEggBridgeSortKey(bridge, reqEvos),
        notes,
      });
    }

    const ranked = rankAndDeduplicate(candidates);
    if (ranked.length === 0) {
      const groupADisplay = ir.entities.groupA
        ? getCanonicalEntityName('egg_group', ir.entities.groupA)
        : '';
      const groupBDisplay = ir.entities.groupB
        ? getCanonicalEntityName('egg_group', ir.entities.groupB)
        : '';
      return buildEmptyResponse(
        'egg_bridge',
        ir,
        `No valid Pokémon bridge exists between ${groupADisplay} and ${groupBDisplay} under active constraints.`
      );
    }
    return buildOkResponse('egg_bridge', ir, ranked);
  }

  if (ir.intent === 'evolution_path') {
    const candidates: RankedEvolutionPathSolution[] = [];
    for (const stepName of ['evo_1_step', 'evo_2_step', 'evo_3_step']) {
      const rows = qMap.get(stepName) ?? [];
      for (const row of rows) {
        const path = row.pathNodes as PokemonSnapshot[];
        const edges = row.pathEdges as EvolutionEdgeInfo[];
        if (!Array.isArray(path) || path.length < 2) continue;
        if (path.some((n) => excludedBaseSlugs.has(n.baseStageSlug))) continue;

        const notes: string[] = [];
        if (ir.constraints.forbidTrade) {
          notes.push('Trade evolutions are excluded by active constraints.');
        }
        if (ir.constraints.forbidEvoItems) {
          notes.push('Item and Stone evolutions are excluded by active constraints.');
        }
        if (edges.some((e) => e.conditionNote)) {
          for (const e of edges) {
            if (e.conditionNote) notes.push(`${e.fromName} -> ${e.toName}: ${e.conditionNote}`);
          }
        }

        candidates.push({
          kind: 'evolution_path',
          dedupKey: path.map((n) => n.slug).join('>'),
          path,
          edges,
          sortKey: buildEvolutionPathSortKey(path, edges),
          notes,
        });
      }
    }

    const ranked = rankAndDeduplicate(candidates);
    if (ranked.length === 0) {
      return buildEmptyResponse(
        'evolution_path',
        ir,
        'No valid evolution path satisfies all active constraints.'
      );
    }
    return buildOkResponse('evolution_path', ir, ranked);
  }

  // breeding_plan
  if (plan.subMode === 'nature_lookup') {
    const rows = (qMap.get('nature_by_slug') ?? qMap.get('nature_by_stats') ?? []) as unknown as NatureRow[];
    if (rows.length === 0) {
      return buildEmptyResponse(
        'breeding_plan',
        ir,
        'No matching Scarlet & Violet nature satisfies the requested stat modifiers (a Pokémon cannot boost and lower the same stat with a beneficial nature).'
      );
    }
    const solutions: RankedBreedingPlanSolution[] = rows.map((nat) => {
      const placeholder: PokemonSnapshot = {
        slug: nat.slug,
        speciesId: 0,
        name: nat.name,
        genderRate: -1,
        canBeMale: false,
        canBeFemale: false,
        isGenderless: true,
        isDitto: false,
        isBaby: false,
        canBreed: false,
        hatchCycles: 0,
        baseStageSlug: nat.slug,
        firstBreedableStageSlug: null,
        requiresEverstoneForForm: false,
        isRegional: false,
        region: null,
      };
      return {
        kind: 'breeding_plan',
        subKind: 'nature_lookup',
        dedupKey: `nature:${nat.slug}`,
        target: placeholder,
        bridges: [],
        sharedEggGroups: [],
        hopCount: 0,
        requiredEvolutions: [],
        natureResult: nat,
        usesDitto: false,
        hatchSteps: 0,
        hatchStepsBoosted: 0,
        sortKey: [nat.slug],
        notes: [
          `Equip an Everstone on a parent (or Ditto) with ${nat.name} nature to pass it 100%; Nature Mints do not change inherited nature.`,
        ],
      };
    });
    // B02 P2: the lookup is ranked through the same deterministic comparator
    // pipeline as every other sub-mode (slug-ascending), so Top-1 never
    // depends on the runtime's row delivery order.
    return buildOkResponse('breeding_plan', ir, rankAndDeduplicate(solutions));
  }

  if (plan.subMode === 'hatch_booster') {
    const rows = qMap.get('hatch_booster_candidates') ?? [];
    const familyEdges = extractEdgesFromOptionalRows(qMap.get('hatch_booster_evolutions') ?? []);
    const candidates: RankedBreedingPlanSolution[] = [];

    for (const row of rows) {
      const p = row.pokemon as PokemonSnapshot;
      if (excludedBaseSlugs.has(p.baseStageSlug)) continue;
      const isHidden = Boolean(row.isHidden);
      const edges = familyEdges.get(p.baseStageSlug) ?? [];
      const reqEvos = findBestEvolutionChain(p.baseStageSlug, p.slug, edges, {
        forbidTrade: ir.constraints.forbidTrade,
        forbidEvoItems: ir.constraints.forbidEvoItems,
      });
      if (reqEvos === null) continue;

      candidates.push({
        kind: 'breeding_plan',
        subKind: 'hatch_booster',
        dedupKey: p.baseStageSlug,
        target: p,
        bridges: [],
        sharedEggGroups: [],
        hopCount: 0,
        requiredEvolutions: reqEvos,
        hatchBoosterAbility: {
          slug: String(row.abilitySlug),
          name: String(row.abilityName),
          isHidden,
        },
        usesDitto: false,
        hatchSteps: p.hatchCycles * 128,
        hatchStepsBoosted: p.hatchCycles * 64,
        sortKey: buildHatchBoosterSortKey(p, isHidden, reqEvos),
        notes: [
          'Keep one Flame Body, Magma Armor, or Steam Engine Pokémon in your party while hatching (effect does not stack).',
        ],
      });
    }

    const ranked = rankAndDeduplicate(candidates);
    if (ranked.length === 0) {
      return buildEmptyResponse(
        'breeding_plan',
        ir,
        'No Hatch Booster Pokémon satisfies all active constraints.'
      );
    }
    return buildOkResponse('breeding_plan', ir, ranked);
  }

  if (plan.subMode === 'partner_compat') {
    const rows = qMap.get('partner_compat') ?? [];
    if (rows.length === 0) {
      return buildEmptyResponse('breeding_plan', ir, 'Target or partner Pokémon not found in Strict Gen 9 roster.');
    }
    const target = rows[0]!.target as PokemonSnapshot;
    const partner = rows[0]!.partner as PokemonSnapshot;
    const rawTargetBreed = (rows[0]!.targetBreedable as PokemonSnapshot | null) ?? target;
    const rawPartnerBreed = (rows[0]!.partnerBreedable as PokemonSnapshot | null) ?? partner;
    const targetBreed = target.canBreed ? target : rawTargetBreed;
    const partnerBreed = partner.canBreed ? partner : rawPartnerBreed;

    const allEvolutions = (qMap.get('all_evolutions') ?? []).map((r) => r.edge as EvolutionEdgeInfo);
    const evoConstraints = {
      forbidTrade: ir.constraints.forbidTrade,
      forbidEvoItems: ir.constraints.forbidEvoItems,
    };

    // Ditto + Ditto / target: ditto rule
    if (target.isDitto && partner.isDitto) {
      return buildEmptyResponse(
        'breeding_plan',
        ir,
        'Ditto cannot produce Ditto eggs (Ditto + Ditto breeding is not possible in Scarlet & Violet).'
      );
    }
    if (target.isDitto || partner.isDitto) {
      if (!ir.constraints.allowDitto) {
        return buildEmptyResponse(
          'breeding_plan',
          ir,
          'Ditto pairing is disabled by active constraint allow_ditto=false.'
        );
      }
      const nonDitto = target.isDitto ? partner : target;
      const nonDittoBreed = target.isDitto ? partnerBreed : targetBreed;
      if (!nonDittoBreed.canBreed) {
        return buildEmptyResponse(
          'breeding_plan',
          ir,
          `${nonDitto.name} belongs to the Undiscovered Egg Group and cannot breed even with Ditto.`
        );
      }
      if (nonDitto.slug === 'manaphy') {
        return buildEmptyResponse(
          'breeding_plan',
          ir,
          'Manaphy cannot be hatched from eggs; breeding Manaphy with Ditto hatches Phione, which does not evolve into Manaphy.'
        );
      }
      const reqEvos = !nonDitto.canBreed
        ? findBestEvolutionChain(nonDitto.slug, nonDittoBreed.slug, allEvolutions, evoConstraints)
        : [];
      if (reqEvos === null) {
        return buildEmptyResponse(
          'breeding_plan',
          ir,
          `Evolving ${nonDitto.name} to breedable stage ${nonDittoBreed.name} is blocked by active trade/item constraints.`
        );
      }
      const notes: string[] = [];
      if (!nonDitto.canBreed && nonDittoBreed.slug !== nonDitto.slug) {
        notes.push(
          `Baby Pokémon rule: ${nonDitto.name} cannot breed directly — evolve ${nonDitto.name} to ${nonDittoBreed.name} first before pairing with Ditto.`
        );
      }
      appendDomainNotes({
        notes,
        ir,
        target: nonDitto,
        breedableTarget: nonDittoBreed,
        usesDitto: true,
        hatchSteps: nonDitto.hatchCycles * 128,
        includeHatchNote: true,
      });
      return buildOkResponse('breeding_plan', ir, [
        {
          kind: 'breeding_plan',
          subKind: 'partner_compat',
          dedupKey: `${target.slug}+${partner.slug}`,
          target: nonDitto,
          breedableTarget: nonDittoBreed,
          partner: target.isDitto ? target : partner,
          bridges: [],
          sharedEggGroups: [{ slug: 'ditto', name: 'Ditto' }],
          hopCount: 0,
          requiredEvolutions: reqEvos,
          usesDitto: true,
          hatchSteps: nonDitto.hatchCycles * 128,
          hatchStepsBoosted: nonDitto.hatchCycles * 64,
          sortKey: [0, nonDitto.speciesId],
          notes,
        },
      ]);
    }

    if (!targetBreed.canBreed || !partnerBreed.canBreed) {
      return buildEmptyResponse(
        'breeding_plan',
        ir,
        `${!targetBreed.canBreed ? target.name : partner.name} is in the Undiscovered Egg Group and cannot produce eggs.`
      );
    }

    const tEvos = !target.canBreed
      ? findBestEvolutionChain(target.slug, targetBreed.slug, allEvolutions, evoConstraints)
      : [];
    const pEvos = !partner.canBreed
      ? findBestEvolutionChain(partner.slug, partnerBreed.slug, allEvolutions, evoConstraints)
      : [];
    if (tEvos === null || pEvos === null) {
      return buildEmptyResponse(
        'breeding_plan',
        ir,
        'Evolving Baby Pokémon to a breedable stage is blocked by active trade/item constraints.'
      );
    }
    const partnerRequiredEvos = [...tEvos, ...pEvos];

    const sharedEggGroups = rows
      .filter((r) => typeof r.sharedGroupSlug === 'string' && r.sharedGroupSlug !== 'ditto')
      .map((r) => ({ slug: String(r.sharedGroupSlug), name: String(r.sharedGroupName) }));

    if (sharedEggGroups.length === 0) {
      return buildEmptyResponse(
        'breeding_plan',
        ir,
        `${target.name} and ${partner.name} share no compatible Egg Groups.`
      );
    }

    const canOpposite =
      (targetBreed.canBeFemale && partnerBreed.canBeMale) ||
      (targetBreed.canBeMale && partnerBreed.canBeFemale);
    if (!canOpposite) {
      return buildEmptyResponse(
        'breeding_plan',
        ir,
        `${target.name} and ${partner.name} cannot form an opposite-gender pair without Ditto.`
      );
    }

    const notes = ['Both parents must have opposite genders (or pair one with Ditto).'];
    if (!target.canBreed && targetBreed.slug !== target.slug) {
      notes.push(
        `Baby Pokémon rule: ${target.name} cannot breed directly — evolve ${target.name} to ${targetBreed.name} first before pairing with ${partnerBreed.name}.`
      );
    }
    if (!partner.canBreed && partnerBreed.slug !== partner.slug) {
      notes.push(
        `Baby Pokémon rule: ${partner.name} cannot breed directly — evolve ${partner.name} to ${partnerBreed.name} first before breeding.`
      );
    }
    appendDomainNotes({
      notes,
      ir,
      target,
      breedableTarget: targetBreed,
      partner: partnerBreed,
      hatchSteps: target.hatchCycles * 128,
      includeHatchNote: true,
    });

    return buildOkResponse('breeding_plan', ir, [
      {
        kind: 'breeding_plan',
        subKind: 'partner_compat',
        dedupKey: `${target.slug}+${partner.slug}`,
        target,
        breedableTarget: targetBreed,
        partner,
        breedablePartner: partnerBreed,
        bridges: [],
        sharedEggGroups,
        hopCount: 0,
        requiredEvolutions: partnerRequiredEvos,
        usesDitto: false,
        hatchSteps: target.hatchCycles * 128,
        hatchStepsBoosted: target.hatchCycles * 64,
        sortKey: [0, target.speciesId, partner.speciesId],
        notes,
      },
    ]);
  }

  // target_plan
  const ctxRows = qMap.get('target_context') ?? [];
  if (ctxRows.length === 0) {
    return buildEmptyResponse('breeding_plan', ir, 'Target Pokémon not found in Strict Gen 9 roster.');
  }

  const target = ctxRows[0]!.target as PokemonSnapshot;
  const basePokemon = (ctxRows[0]!.basePokemon as PokemonSnapshot | null) ?? target;
  const breedableTarget = (ctxRows[0]!.breedablePokemon as PokemonSnapshot | null) ?? null;

  if (target.isDitto) {
    return buildEmptyResponse(
      'breeding_plan',
      ir,
      'Ditto cannot produce Ditto eggs (Ditto + Ditto breeding is not possible in Scarlet & Violet).'
    );
  }
  if (target.slug === 'manaphy') {
    return buildEmptyResponse(
      'breeding_plan',
      ir,
      'Manaphy cannot be hatched from eggs; breeding Manaphy with Ditto hatches Phione, which does not evolve into Manaphy.'
    );
  }

  if (excludedBaseSlugs.has(target.baseStageSlug)) {
    return buildEmptyResponse(
      'breeding_plan',
      ir,
      `Target ${target.name}'s evolutionary family is excluded by active constraints.`
    );
  }

  // Ability resolution (if requested)
  let abilityResult: RankedBreedingPlanSolution['abilityResult'] | undefined;
  if (ir.entities.ability) {
    const abRows = (qMap.get('target_abilities') ?? []) as unknown as AbilityRow[];
    const regularSlots = abRows.filter((a) => !a.isHidden);
    if (ir.entities.ability.kind === 'hidden') {
      const hidden = abRows.find((a) => a.isHidden);
      if (!hidden) {
        return buildEmptyResponse(
          'breeding_plan',
          ir,
          `${target.name} has no Hidden Ability in Scarlet & Violet.`
        );
      }
      abilityResult = {
        slug: hidden.slug,
        name: hidden.name,
        isHidden: true,
        slot: hidden.slot,
        hasAlternateRegularSlot: false,
      };
    } else {
      const targetAbSlug = ir.entities.ability.slug;
      const matched = abRows.find((a) => a.slug === targetAbSlug);
      if (!matched) {
        return buildEmptyResponse(
          'breeding_plan',
          ir,
          `${target.name} does not have the requested ability in Scarlet & Violet.`
        );
      }
      abilityResult = {
        slug: matched.slug,
        name: matched.name,
        isHidden: matched.isHidden,
        slot: matched.slot,
        hasAlternateRegularSlot: !matched.isHidden && regularSlots.length > 1,
      };
    }
  }

  // Nature resolution (if requested)
  let natureResult: RankedBreedingPlanSolution['natureResult'] | undefined;
  if (ir.entities.nature || ir.entities.natureUp || ir.entities.natureDown) {
    const natRows = (qMap.get('nature_by_slug') ?? qMap.get('nature_by_stats') ?? []) as unknown as NatureRow[];
    if (natRows.length === 0) {
      return buildEmptyResponse(
        'breeding_plan',
        ir,
        'No matching Scarlet & Violet nature satisfies the requested stat modifiers.'
      );
    }
    natureResult = natRows[0]!;
  }

  const allEvolutions = (qMap.get('all_evolutions') ?? []).map((r) => r.edge as EvolutionEdgeInfo);

  // If no target move: direct breeding / ability / nature plan
  if (!ir.entities.move) {
    const effectiveBreedTarget = target.canBreed ? target : breedableTarget;
    if (!effectiveBreedTarget || !effectiveBreedTarget.canBreed) {
      return buildEmptyResponse(
        'breeding_plan',
        ir,
        `${target.name} cannot breed in Scarlet & Violet (Undiscovered Egg Group).`
      );
    }

    const usesDitto = effectiveBreedTarget.isGenderless || !effectiveBreedTarget.canBeFemale;
    if (usesDitto && !ir.constraints.allowDitto) {
      const kindTxt = effectiveBreedTarget.isGenderless ? 'genderless' : 'male-only';
      const subject =
        effectiveBreedTarget.slug !== target.slug
          ? `${target.name}'s breedable stage (${effectiveBreedTarget.name})`
          : target.name;
      return buildEmptyResponse(
        'breeding_plan',
        ir,
        `${subject} is ${kindTxt} and requires Ditto (allow_ditto=false is active).`
      );
    }

    const babyUnlockEvos = !target.canBreed
      ? findBestEvolutionChain(target.slug, effectiveBreedTarget.slug, allEvolutions, {
          forbidTrade: ir.constraints.forbidTrade,
          forbidEvoItems: ir.constraints.forbidEvoItems,
        })
      : [];
    if (babyUnlockEvos === null) {
      return buildEmptyResponse(
        'breeding_plan',
        ir,
        `Evolving ${target.name} to breedable stage ${effectiveBreedTarget.name} is blocked by active trade/item constraints.`
      );
    }

    const hatchSteps = target.hatchCycles * 128;
    const notes: string[] = [];
    const parentAbilityName = resolveParentAbilityName(qMap, effectiveBreedTarget.slug, abilityResult);
    appendDomainNotes({
      notes,
      ir,
      target,
      breedableTarget: effectiveBreedTarget,
      abilityResult,
      parentAbilityName,
      natureResult,
      hatchSteps,
      usesDitto,
      includeHatchNote: true,
    });

    return buildOkResponse('breeding_plan', ir, [
      {
        kind: 'breeding_plan',
        subKind: 'direct_plan',
        dedupKey: target.slug,
        target,
        breedableTarget: effectiveBreedTarget,
        bridges: [],
        sharedEggGroups: [],
        hopCount: 0,
        requiredEvolutions: babyUnlockEvos,
        abilityResult,
        natureResult,
        usesDitto,
        hatchSteps,
        hatchStepsBoosted: Math.floor(hatchSteps / 2),
        sortKey: [0, target.speciesId, target.slug],
        notes,
      },
    ]);
  }

  // Move requested: Egg Move / Native / Mirror Herb / Light Ball
  const moveInfoRows = qMap.get('target_move_info') ?? [];
  if (moveInfoRows.length === 0) {
    return buildEmptyResponse('breeding_plan', ir, 'Target Pokémon or Move not found in Strict Gen 9 roster.');
  }
  const mInfo = moveInfoRows[0]!;
  const moveObj = { slug: String(mInfo.moveSlug), name: String(mInfo.moveName) };
  const baseIsEggMove = Boolean(mInfo.baseIsEggMove);
  const mirrorHerbTransferable = Boolean(mInfo.baseMirrorHerbTransferable);
  const baseSpecialItem = (mInfo.baseSpecialItem as string | null) ?? null;

  // Baby unlock evolution chain ONLY when target itself cannot breed (e.g., pichu -> pikachu)
  let babyUnlockEvos: EvolutionEdgeInfo[] = [];
  let babyUnlockBlocked = false;
  if (!target.canBreed && breedableTarget && breedableTarget.slug !== target.slug) {
    const chain = findBestEvolutionChain(target.slug, breedableTarget.slug, allEvolutions, {
      forbidTrade: ir.constraints.forbidTrade,
      forbidEvoItems: ir.constraints.forbidEvoItems,
    });
    if (chain === null) {
      babyUnlockBlocked = true;
    } else {
      babyUnlockEvos = chain;
    }
  }

  const effectiveBreedTarget = target.canBreed ? target : breedableTarget;
  const canBreedTarget = Boolean(
    effectiveBreedTarget &&
      effectiveBreedTarget.canBreed &&
      effectiveBreedTarget.canBeFemale &&
      !babyUnlockBlocked
  );

  const candidates: RankedBreedingPlanSolution[] = [];
  const hatchSteps = target.hatchCycles * 128;
  const lineRequiresDitto = Boolean(
    effectiveBreedTarget && (effectiveBreedTarget.isGenderless || !effectiveBreedTarget.canBeFemale)
  );
  let dittoBlockedNative = false;

  // 0-hop: Native learnset on target's evolutionary line
  const nativeRows = qMap.get('native_line_learners') ?? [];
  for (const row of nativeRows) {
    const donor = row.donor as PokemonSnapshot;
    const reqEvos = findBestEvolutionChain(basePokemon.slug, donor.slug, allEvolutions, {
      forbidTrade: ir.constraints.forbidTrade,
      forbidEvoItems: ir.constraints.forbidEvoItems,
    });
    if (reqEvos === null) continue;

    const breedParent = (donor.canBreed ? donor : effectiveBreedTarget) ?? undefined;
    const nativeNeedsDitto = Boolean(
      lineRequiresDitto || (breedParent && (breedParent.isGenderless || !breedParent.canBeFemale))
    );
    if (nativeNeedsDitto && !ir.constraints.allowDitto) {
      dittoBlockedNative = true;
      continue;
    }

    const method = (row.bestDirectMethod as BreedingAcquireMethod) ?? 'level-up';
    const learnLevel = (row.learnLevel as number | null) ?? null;
    const specialItem = (row.specialItem as string | null) ?? null;

    const parentAbilityName = breedParent
      ? resolveParentAbilityName(qMap, breedParent.slug, abilityResult)
      : undefined;
    const notes: string[] = [];
    appendDomainNotes({
      notes,
      ir,
      target,
      breedableTarget: breedParent,
      donor,
      abilityResult,
      parentAbilityName,
      natureResult,
      hatchSteps,
      usesDitto: nativeNeedsDitto,
      includeHatchNote: nativeNeedsDitto || !target.canBreed,
    });

    candidates.push({
      kind: 'breeding_plan',
      subKind: 'egg_move',
      dedupKey: donor.baseStageSlug,
      target,
      breedableTarget: breedParent,
      move: moveObj,
      donor,
      donorLearnMethod: method,
      donorLearnLevel: learnLevel,
      donorSpecialItem: specialItem,
      bridges: [],
      sharedEggGroups: [],
      hopCount: 0,
      requiredEvolutions: reqEvos,
      abilityResult,
      natureResult,
      usesDitto: nativeNeedsDitto,
      hatchSteps,
      hatchStepsBoosted: Math.floor(hatchSteps / 2),
      sortKey: buildBreedingMoveSortKey({
        hopCount: 0,
        donor,
        bridges: [],
        targetBreedable: breedParent ?? target,
        donorLearnMethod: method,
        donorLearnLevel: learnLevel,
        donorSpecialItem: specialItem,
        requiredEvolutions: reqEvos,
        usesDitto: nativeNeedsDitto,
      }),
      notes,
    });
  }

  // 0-hop: Special Light Ball case (pichu -> volt-tackle)
  if (baseSpecialItem === 'light-ball') {
    if (ir.constraints.forbidEvoItems) {
      // Light Ball is a held breeding item: forbid_evo_items blocks the whole
      // route (domain-solver-ranking §2.2 Example C), since Mirror Herb cannot
      // transfer Volt Tackle.
    } else if (canBreedTarget && effectiveBreedTarget) {
      // B02-L06: usesDitto reflects the actual breed-target need (Pikachu and
      // Raichu are 50/50 and need no Ditto); a male-only/genderless breedable
      // stage needs Ditto, so with allow_ditto=false the route is blocked.
      const lightBallUsesDitto = lineRequiresDitto;
      if (lightBallUsesDitto && !ir.constraints.allowDitto) {
        dittoBlockedNative = true;
      } else {
        const notes = [
          'Light Ball rule: Equip a Light Ball on a Pikachu or Raichu parent at a Picnic to hatch Pichu knowing Volt Tackle (Mirror Herb cannot transfer Volt Tackle).',
        ];
        appendDomainNotes({
          notes,
          ir,
          target,
          breedableTarget: effectiveBreedTarget,
          donor: effectiveBreedTarget,
          abilityResult,
          natureResult,
          hatchSteps,
          usesDitto: lightBallUsesDitto,
          includeHatchNote: true,
        });

        candidates.push({
          kind: 'breeding_plan',
          subKind: 'egg_move',
          dedupKey: `${basePokemon.slug}:light-ball`,
          target,
          breedableTarget: effectiveBreedTarget,
          move: moveObj,
          donor: effectiveBreedTarget,
          donorLearnMethod: 'light-ball',
          donorLearnLevel: null,
          donorSpecialItem: 'light-ball',
          bridges: [],
          sharedEggGroups: [],
          hopCount: 0,
          requiredEvolutions: babyUnlockEvos,
          abilityResult,
          natureResult,
          usesDitto: lightBallUsesDitto,
          hatchSteps,
          hatchStepsBoosted: Math.floor(hatchSteps / 2),
          sortKey: buildBreedingMoveSortKey({
            hopCount: 0,
            donor: effectiveBreedTarget,
            bridges: [],
            targetBreedable: effectiveBreedTarget,
            donorLearnMethod: 'light-ball',
            donorLearnLevel: null,
            donorSpecialItem: 'light-ball',
            requiredEvolutions: babyUnlockEvos,
            usesDitto: lightBallUsesDitto,
          }),
          notes,
        });
      }
    }
  }

  // 0-hop: Mirror Herb Picnic transfer (only if mirrorHerbTransferable === true on baseStageSlug)
  const mirrorHerbBlockedByDitto =
    lineRequiresDitto && !ir.constraints.allowDitto && Boolean(!target.canBreed || abilityResult || natureResult);
  if (
    !mirrorHerbBlockedByDitto &&
    ir.constraints.allowMirrorHerb &&
    baseIsEggMove &&
    mirrorHerbTransferable &&
    baseSpecialItem === null
  ) {
    const mhRows = qMap.get('mirror_herb_donors') ?? [];
    for (const row of mhRows) {
      const donor = row.donor as PokemonSnapshot;
      if (excludedBaseSlugs.has(donor.baseStageSlug)) continue;
      if (donor.baseStageSlug === target.baseStageSlug) continue;

      const reqEvos = findBestEvolutionChain(donor.baseStageSlug, donor.slug, allEvolutions, {
        forbidTrade: ir.constraints.forbidTrade,
        forbidEvoItems: ir.constraints.forbidEvoItems,
      });
      if (reqEvos === null) continue;

      const method = (row.bestDirectMethod as BreedingAcquireMethod) ?? 'level-up';
      const learnLevel = (row.learnLevel as number | null) ?? null;
      const specialItem = (row.specialItem as string | null) ?? null;
      const notes = [
        'Mirror Herb Picnic rule: Give the target Pokémon a Mirror Herb with at least 1 empty move slot and start a Picnic with the donor (no Egg Group or gender match required).',
      ];
      const mhParentAbilityName = effectiveBreedTarget
        ? resolveParentAbilityName(qMap, effectiveBreedTarget.slug, abilityResult)
        : undefined;
      appendDomainNotes({
        notes,
        ir,
        target,
        breedableTarget: effectiveBreedTarget ?? undefined,
        donor,
        abilityResult,
        parentAbilityName: mhParentAbilityName,
        natureResult,
        hatchSteps,
        includeHatchNote: false,
      });

      candidates.push({
        kind: 'breeding_plan',
        subKind: 'mirror_herb',
        dedupKey: donor.baseStageSlug,
        target,
        breedableTarget: effectiveBreedTarget ?? undefined,
        move: moveObj,
        donor,
        donorLearnMethod: method,
        donorLearnLevel: learnLevel,
        donorSpecialItem: specialItem,
        bridges: [],
        sharedEggGroups: [],
        hopCount: 0,
        requiredEvolutions: reqEvos,
        abilityResult: abilityResult
          ? { ...abilityResult, ...(mhParentAbilityName ? { parentAbilityName: mhParentAbilityName } : {}) }
          : undefined,
        natureResult,
        usesDitto: false,
        hatchSteps,
        hatchStepsBoosted: Math.floor(hatchSteps / 2),
        sortKey: buildBreedingMoveSortKey({
          hopCount: 0,
          donor,
          bridges: [],
          targetBreedable: breedableTarget ?? target,
          donorLearnMethod: method,
          donorLearnLevel: learnLevel,
          donorSpecialItem: specialItem,
          requiredEvolutions: reqEvos,
          usesDitto: false,
        }),
        notes,
      });
    }
  }

  // Classic 1..3-hop chains (only if baseStageSlug has isEggMove === true and target can breed as female)
  if (baseIsEggMove && canBreedTarget && effectiveBreedTarget) {
    const addClassicCandidate = (
      hopCount: 1 | 2 | 3,
      donor: PokemonSnapshot,
      bridges: PokemonSnapshot[],
      sharedEggGroups: Array<{ slug: string; name: string }>,
      method: BreedingAcquireMethod,
      learnLevel: number | null,
      specialItem: string | null
    ) => {
      if (excludedBaseSlugs.has(donor.baseStageSlug)) return;
      if (donor.baseStageSlug === target.baseStageSlug) return;
      for (const br of bridges) {
        if (excludedBaseSlugs.has(br.baseStageSlug)) return;
      }

      const donorEvos = findBestEvolutionChain(donor.baseStageSlug, donor.slug, allEvolutions, {
        forbidTrade: ir.constraints.forbidTrade,
        forbidEvoItems: ir.constraints.forbidEvoItems,
      });
      if (donorEvos === null) return;

      const bridgeEvos: EvolutionEdgeInfo[] = [];
      for (const br of bridges) {
        const be = findBestEvolutionChain(br.baseStageSlug, br.slug, allEvolutions, {
          forbidTrade: ir.constraints.forbidTrade,
          forbidEvoItems: ir.constraints.forbidEvoItems,
        });
        if (be === null) return;
        bridgeEvos.push(...be);
      }

      const requiredEvolutions = [...donorEvos, ...bridgeEvos, ...babyUnlockEvos];
      const classicParentAbilityName = resolveParentAbilityName(qMap, effectiveBreedTarget.slug, abilityResult);
      const notes: string[] = [];
      appendDomainNotes({
        notes,
        ir,
        target,
        breedableTarget: effectiveBreedTarget,
        donor,
        bridges,
        abilityResult,
        parentAbilityName: classicParentAbilityName,
        natureResult,
        hatchSteps,
        includeHatchNote: true,
      });

      candidates.push({
        kind: 'breeding_plan',
        subKind: 'egg_move',
        dedupKey: donor.baseStageSlug,
        target,
        breedableTarget: effectiveBreedTarget,
        move: moveObj,
        donor,
        donorLearnMethod: method,
        donorLearnLevel: learnLevel,
        donorSpecialItem: specialItem,
        bridges,
        sharedEggGroups,
        hopCount,
        requiredEvolutions,
        abilityResult: abilityResult
          ? { ...abilityResult, ...(classicParentAbilityName ? { parentAbilityName: classicParentAbilityName } : {}) }
          : undefined,
        natureResult,
        usesDitto: false,
        hatchSteps,
        hatchStepsBoosted: Math.floor(hatchSteps / 2),
        sortKey: buildBreedingMoveSortKey({
          hopCount,
          donor,
          bridges,
          sharedEggGroups,
          targetBreedable: effectiveBreedTarget,
          donorLearnMethod: method,
          donorLearnLevel: learnLevel,
          donorSpecialItem: specialItem,
          requiredEvolutions,
          usesDitto: false,
        }),
        notes,
      });
    };

    for (const row of qMap.get('classic_1_hop') ?? []) {
      addClassicCandidate(
        1,
        row.donor as PokemonSnapshot,
        [],
        [{ slug: String(row.eg1Slug), name: String(row.eg1Name) }],
        (row.bestDirectMethod as BreedingAcquireMethod) ?? 'level-up',
        (row.learnLevel as number | null) ?? null,
        (row.specialItem as string | null) ?? null
      );
    }

    for (const row of qMap.get('classic_2_hop') ?? []) {
      addClassicCandidate(
        2,
        row.donor as PokemonSnapshot,
        [row.bridge1 as PokemonSnapshot],
        [
          { slug: String(row.eg1Slug), name: String(row.eg1Name) },
          { slug: String(row.eg2Slug), name: String(row.eg2Name) },
        ],
        (row.bestDirectMethod as BreedingAcquireMethod) ?? 'level-up',
        (row.learnLevel as number | null) ?? null,
        (row.specialItem as string | null) ?? null
      );
    }

    for (const row of qMap.get('classic_3_hop') ?? []) {
      addClassicCandidate(
        3,
        row.donor as PokemonSnapshot,
        [row.bridge2 as PokemonSnapshot, row.bridge1 as PokemonSnapshot],
        [
          { slug: String(row.eg1Slug), name: String(row.eg1Name) },
          { slug: String(row.eg2Slug), name: String(row.eg2Name) },
          { slug: String(row.eg3Slug), name: String(row.eg3Name) },
        ],
        (row.bestDirectMethod as BreedingAcquireMethod) ?? 'level-up',
        (row.learnLevel as number | null) ?? null,
        (row.specialItem as string | null) ?? null
      );
    }
  }

  const ranked = rankAndDeduplicate(candidates);
  if (ranked.length === 0) {
    let reason = `No valid breeding chain satisfies all active constraints within ${ir.constraints.maxHops} hops for ${target.name} learning ${moveObj.name}.`;
    if (baseSpecialItem === 'light-ball') {
      reason = `No valid breeding chain satisfies all active constraints within ${ir.constraints.maxHops} hops (${target.name} line requires Light Ball for ${moveObj.name}; Mirror Herb cannot transfer ${moveObj.name}).`;
    } else if (
      dittoBlockedNative ||
      (lineRequiresDitto && !ir.constraints.allowDitto && (baseIsEggMove || nativeRows.length > 0))
    ) {
      const kindTxt = effectiveBreedTarget?.isGenderless ? 'genderless' : 'male-only';
      const breedLineNames = Array.from(
        new Set([
          ...(effectiveBreedTarget ? [effectiveBreedTarget.name] : []),
          ...nativeRows
            .map((r) => (r.donor as PokemonSnapshot).name)
            .filter((name) => name !== target.name),
        ])
      );
      const lineTxt = breedLineNames.length > 0 ? ` (${breedLineNames.join('/')})` : '';
      reason = `${target.name}'s breedable line${lineTxt} is ${kindTxt} and requires Ditto (allow_ditto=false is active).`;
    } else if (!baseIsEggMove) {
      reason = `${target.name} cannot learn ${moveObj.name} as a Scarlet & Violet Egg Move or direct learnset move under active constraints.`;
    }
    return buildEmptyResponse('breeding_plan', ir, reason);
  }

  return buildOkResponse('breeding_plan', ir, ranked);
}
