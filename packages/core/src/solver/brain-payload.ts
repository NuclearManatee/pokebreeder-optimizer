import type { BreederQueryIR } from '../contracts/query-ir.js';
import type {
  ActionSolution,
  BrainTop1Payload,
  EvolutionEdgeInfo,
  RankedBreedingPlanSolution,
  RankedEggBridgeSolution,
  RankedEvolutionPathSolution,
  RankedSolution,
  SolveResponse,
} from '../contracts/solver-types.js';
import { formatNatureStatLabel, getCanonicalEntityName } from '../dsl/entity-resolver.js';

/**
 * Generates a 6-hex nonce strictly via isomorphic Web Crypto API (zero node:crypto).
 */
export function generateHexNonce(): string {
  const bytes = new Uint8Array(3);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const ITEM_NAME_OVERRIDES: Record<string, string> = {
  'kings-rock': "King's Rock",
  'up-grade': 'Upgrade',
};

export function formatItemDisplayName(slug: string): string {
  const lower = slug.toLowerCase();
  const override = ITEM_NAME_OVERRIDES[lower];
  if (override) return override;
  return lower
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function formatEvoEdgeDetail(edge: EvolutionEdgeInfo): string {
  const parts: string[] = [];
  if (edge.minLevel !== null) parts.push(`Lv. ${edge.minLevel}`);
  if (edge.requiresTrade && edge.item) {
    parts.push(`trade holding ${formatItemDisplayName(edge.item)}`);
  } else if (edge.requiresTrade) {
    parts.push('trade');
  } else if (edge.item && edge.trigger === 'level-up') {
    parts.push(`hold ${formatItemDisplayName(edge.item)}`);
  } else if (edge.item) {
    parts.push(`use ${formatItemDisplayName(edge.item)}`);
  }
  if (!edge.requiresTrade && edge.trigger === 'use-item') parts.push('no trade required');
  if (edge.requiresFriendship) parts.push('high friendship');
  if (edge.timeOfDay) parts.push(edge.timeOfDay);
  if (edge.genderRequired) parts.push(`${edge.genderRequired} only`);
  if (edge.conditionNote) parts.push(edge.conditionNote);
  const detail = parts.length > 0 ? ` (${parts.join('; ')})` : '';
  return `${edge.fromName} -> ${edge.toName}${detail}`;
}

export function formatLearnDetail(
  method: RankedBreedingPlanSolution['donorLearnMethod'],
  learnLevel: number | null | undefined,
  specialItem: string | null | undefined
): string {
  if (specialItem) return `holding ${formatItemDisplayName(specialItem)}`;
  if (method === 'level-up') {
    // Explicit rule: learnLevel === 0 -> "(learns <Move> on evolution)", never "at lv 0"
    if (learnLevel === 0) return 'on evolution';
    if (learnLevel !== null && learnLevel !== undefined) return `at lv ${learnLevel}`;
    return 'via level-up';
  }
  if (method === 'machine') return 'via TM';
  if (method === 'tutor') return 'via tutor';
  return 'via Mirror Herb';
}

/**
 * The egg always hatches into the target's base evolutionary stage (B02-M11):
 * a payload step that says "Egg: X" must name the species that actually
 * hatches, never an evolved target requested by the user.
 */
function eggSpeciesName(sol: { target: { baseStageSlug: string; slug: string; name: string } }): string {
  return getCanonicalEntityName('pokemon', sol.target.baseStageSlug);
}

export function toActionSolution(sol: RankedSolution): ActionSolution {
  if (sol.kind === 'evolution_path') {
    const hasTrade = sol.edges.some((e) => e.requiresTrade);
    const hasItem = sol.edges.some((e) => e.requiresItem);
    const tag = hasTrade ? 'trade' : hasItem ? 'item' : 'level-up';
    return {
      headline: `BEST_OPTION [${sol.edges.length} ${sol.edges.length === 1 ? 'step' : 'steps'}, ${tag}]:`,
      summaryTag: `${sol.edges.length} ${sol.edges.length === 1 ? 'step' : 'steps'}, ${tag}`,
      steps: sol.edges.map((e, idx) => `STEP ${idx + 1} (Evolve): ${formatEvoEdgeDetail(e)}`),
    };
  }

  if (sol.kind === 'egg_bridge') {
    const genderLabel = sol.bidirectional
      ? 'bidirectional, 50/50 gender'
      : sol.bridge.canBeMale
        ? 'one-way (male only)'
        : 'one-way (female only)';
    return {
      headline: `BEST_OPTION [${genderLabel}]:`,
      summaryTag: genderLabel,
      steps: [
        `BRIDGE: ${sol.bridge.name} [Egg Groups: ${sol.groupA.name}, ${sol.groupB.name}] (~${sol.hatchSteps.toLocaleString('en-US')} hatch steps)`,
      ],
    };
  }

  // breeding_plan
  if (sol.subKind === 'hatch_booster') {
    const slotLabel = sol.hatchBoosterAbility?.isHidden ? 'hidden ability' : 'standard ability';
    const stageLabel = sol.requiredEvolutions.length === 0 ? 'base stage' : `${sol.requiredEvolutions.length} evo`;
    return {
      headline: `BEST_OPTION [${slotLabel}, ${stageLabel}]:`,
      summaryTag: `${slotLabel}, ${stageLabel}`,
      steps: [
        `HATCH_BOOSTER: ${sol.target.name} (Ability: ${sol.hatchBoosterAbility?.name ?? ''} — ${slotLabel}, halves egg hatch steps in party)`,
      ],
    };
  }

  if (sol.subKind === 'nature_lookup' && sol.natureResult) {
    const mod = sol.natureResult.isNeutral
      ? 'Neutral'
      : `+${formatNatureStatLabel(sol.natureResult.increasedStat)}, -${formatNatureStatLabel(sol.natureResult.decreasedStat)}`;
    return {
      headline: 'BEST_OPTION [nature]:',
      summaryTag: 'nature',
      steps: [`NATURE: ${sol.natureResult.name} (${mod})`],
    };
  }

  if (sol.subKind === 'partner_compat' && sol.partner) {
    const shared = sol.sharedEggGroups.map((g) => g.name).join(', ');
    const breedTgt = sol.breedableTarget ?? sol.target;
    const breedPrt = sol.breedablePartner ?? sol.partner;
    const tgtLabel =
      breedTgt.slug !== sol.target.slug
        ? `${breedTgt.name} (evolved from ${sol.target.name})`
        : sol.target.name;
    const prtLabel =
      breedPrt.slug !== sol.partner.slug
        ? `${breedPrt.name} (evolved from ${sol.partner.name})`
        : sol.partner.name;
    const offspringNote =
      breedTgt.slug !== sol.target.slug
        ? breedTgt.canBeFemale
          ? ` -> Offspring: ${sol.target.name} (when ${breedTgt.name} is female)`
          : ` -> Offspring: ${prtLabel} (note: ${breedTgt.name} is male-only and produces ${prtLabel} eggs unless paired with Ditto)`
        : ' -> Offspring species follows the female parent';
    const pairLabel = sol.usesDitto
      ? `${tgtLabel} + Ditto [Ditto Pairing] -> Offspring species follows ${sol.target.name}`
      : `${tgtLabel} + ${prtLabel} [Shared Egg Group: ${shared}]${offspringNote}`;
    const steps: string[] = [];
    let stepNum = 1;
    for (const evo of sol.requiredEvolutions) {
      steps.push(`STEP ${stepNum++} (Evolve): ${formatEvoEdgeDetail(evo)}`);
    }
    steps.push(`PAIR: ${pairLabel}`);
    return {
      headline: 'BEST_OPTION [compatible pair]:',
      summaryTag: 'compatible pair',
      steps,
    };
  }

  if (sol.subKind === 'direct_plan') {
    const steps: string[] = [];
    let stepNum = 1;
    for (const evo of sol.requiredEvolutions) {
      steps.push(`STEP ${stepNum++} (Evolve): ${formatEvoEdgeDetail(evo)}`);
    }
    const breedable = sol.breedableTarget ?? sol.target;
    const extras: string[] = [];
    if (sol.abilityResult) {
      extras.push(
        sol.abilityResult.isHidden
          ? `Hidden Ability: ${sol.abilityResult.name}`
          : `Ability: ${sol.abilityResult.name}`
      );
    }
    if (sol.natureResult) extras.push(`Nature: ${sol.natureResult.name}`);
    const extraTxt = extras.length > 0 ? ` (${extras.join(', ')})` : '';
    const partnerTxt = sol.usesDitto ? 'Ditto' : `compatible ${breedable.name} / Egg Group mate`;
    steps.push(
      `STEP ${stepNum} (Breed): ${breedable.name} + ${partnerTxt} -> Egg: ${eggSpeciesName(sol)}${extraTxt}`
    );
    return {
      headline: 'BEST_OPTION [direct plan]:',
      summaryTag: 'direct plan',
      steps,
    };
  }

  // egg_move or mirror_herb
  const moveName = sol.move?.name ?? 'Move';
  const donor = sol.donor!;
  const targetBreed = sol.breedableTarget ?? sol.target;
  const steps: string[] = [];
  let stepNum = 1;

  if (sol.subKind === 'mirror_herb') {
    const learnDetail = formatLearnDetail(sol.donorLearnMethod, sol.donorLearnLevel, sol.donorSpecialItem);
    steps.push(
      `STEP ${stepNum++} (Donor): ${donor.name} (learns ${moveName} ${learnDetail})`
    );
    steps.push(
      `STEP ${stepNum} (Picnic Transfer): ${sol.target.name} (holding Mirror Herb, empty move slot) + ${donor.name} at Picnic -> ${sol.target.name} learns ${moveName}`
    );
    return {
      headline: 'BEST_OPTION [0-hop, Mirror Herb]:',
      summaryTag: '0-hop, Mirror Herb',
      steps,
    };
  }

  if (sol.hopCount === 0) {
    const learnDetail = formatLearnDetail(sol.donorLearnMethod, sol.donorLearnLevel, sol.donorSpecialItem);
    steps.push(
      `STEP ${stepNum++} (Native): ${donor.name} learns ${moveName} ${learnDetail}`
    );
    if (sol.donorSpecialItem) {
      steps.push(
        `STEP ${stepNum} (Breed): ${targetBreed.name} (holding ${formatItemDisplayName(sol.donorSpecialItem)}) + ${sol.usesDitto ? 'Ditto' : 'compatible mate'} -> Egg: ${eggSpeciesName(sol)} (${moveName})`
      );
    } else if (sol.usesDitto) {
      const extras: string[] = [moveName];
      if (sol.abilityResult) {
        extras.push(
          sol.abilityResult.isHidden ? `60% ${sol.abilityResult.name}` : sol.abilityResult.name
        );
      }
      if (sol.natureResult) extras.push(sol.natureResult.name);
      const breedParent = donor.canBreed ? donor : targetBreed;
      steps.push(
        `STEP ${stepNum} (Breed): ${breedParent.name} + Ditto -> Egg: ${eggSpeciesName(sol)} (${extras.join(', ')})`
      );
    }
    const methodLabel =
      sol.donorLearnMethod === 'light-ball'
        ? 'Light Ball'
        : (sol.donorLearnMethod ?? 'level-up');
    return {
      headline: `BEST_OPTION [0-hop, ${methodLabel}]:`,
      summaryTag: `0-hop, ${methodLabel}`,
      steps,
    };
  }

  // Classic 1..3-hop chain
  const learnDetail = formatLearnDetail(sol.donorLearnMethod, sol.donorLearnLevel, sol.donorSpecialItem);
  steps.push(
    `STEP ${stepNum++} (Donor): Male ${donor.name} (learns ${moveName} ${learnDetail})`
  );

  let prevMale = donor.name;
  for (let i = 0; i < sol.bridges.length; i++) {
    const br = sol.bridges[i]!;
    const egName = sol.sharedEggGroups[sol.sharedEggGroups.length - 1 - i]?.name ?? 'Egg Group';
    steps.push(
      `STEP ${stepNum++} (Bridge): Male ${prevMale} + Female ${br.name} [Egg Group: ${egName}] -> Egg: Male ${br.name} (${moveName})`
    );
    prevMale = br.name;
  }

  const finalEgName = sol.sharedEggGroups[0]?.name ?? 'Egg Group';
  const targetSuffixParts: string[] = [moveName];
  if (sol.abilityResult) {
    targetSuffixParts.push(
      sol.abilityResult.isHidden ? `60% ${sol.abilityResult.name}` : sol.abilityResult.name
    );
  }
  const motherLabel = sol.abilityResult?.isHidden
    ? `Female ${targetBreed.name} (Hidden Ability: ${sol.abilityResult.parentAbilityName ?? sol.abilityResult.name})`
    : `Female ${targetBreed.name}`;

  steps.push(
    `STEP ${stepNum} (Final Breed): Male ${prevMale} (${moveName}) + ${motherLabel} [Egg Group: ${finalEgName}] -> Egg: ${eggSpeciesName(sol)} (${targetSuffixParts.join(', ')})`
  );

  const methodTag = sol.donorSpecialItem
    ? formatItemDisplayName(sol.donorSpecialItem)
    : sol.donorLearnMethod === 'light-ball'
      ? 'Light Ball'
      : (sol.donorLearnMethod ?? 'level-up');
  return {
    headline: `BEST_OPTION [${sol.hopCount}-hop, ${methodTag}]:`,
    summaryTag: `${sol.hopCount}-hop, ${methodTag}`,
    steps,
  };
}

function buildActiveConstraintsList(ir: BreederQueryIR): string[] {
  if (ir.intent === 'breeding_plan' && !ir.entities.targetPokemon && !ir.entities.hatchBooster) {
    return ['none'];
  }
  const items: string[] = [];
  if (ir.intent === 'breeding_plan' && ir.entities.targetPokemon && !ir.entities.partnerPokemon && !ir.entities.hatchBooster) {
    items.push(`allow_mirror_herb=${ir.constraints.allowMirrorHerb}`);
  }
  if (ir.intent === 'breeding_plan' && !ir.entities.hatchBooster) {
    items.push(`allow_ditto=${ir.constraints.allowDitto}`);
  }
  items.push(`forbid_trade=${ir.constraints.forbidTrade}`);
  items.push(`forbid_evo_items=${ir.constraints.forbidEvoItems}`);
  if (ir.constraints.excludedFamilies.length > 0) {
    items.push(
      `exclude=${ir.constraints.excludedFamilies
        .map((slug) => getCanonicalEntityName('pokemon', slug))
        .join(',')}`
    );
  }
  if (ir.entities.ability) {
    items.push(
      ir.entities.ability.kind === 'hidden'
        ? 'target_ability=hidden'
        : `target_ability=${getCanonicalEntityName('ability', ir.entities.ability.slug)}`
    );
  }
  if (ir.entities.nature) {
    items.push(`target_nature=${getCanonicalEntityName('nature', ir.entities.nature)}`);
  } else if (ir.entities.natureUp || ir.entities.natureDown) {
    const parts: string[] = [];
    if (ir.entities.natureUp) parts.push(`+${formatNatureStatLabel(ir.entities.natureUp)}`);
    if (ir.entities.natureDown) parts.push(`-${formatNatureStatLabel(ir.entities.natureDown)}`);
    items.push(`target_nature=${parts.join('/')}`);
  }
  return items;
}

export function buildBrainTop1Payload(
  solve: Omit<SolveResponse, 'brainPayload'>,
  ir: BreederQueryIR
): BrainTop1Payload {
  const top = solve.solutions[0];
  return {
    intent: solve.intent,
    status: solve.status,
    total_solutions: solve.total_solutions,
    // B02-L04: shown is 1 only when a real top solution exists; an ok-but-empty
    // response must never advertise a solution it cannot show.
    shown: top ? 1 : 0,
    active_constraints: buildActiveConstraintsList(ir),
    top_solution: top ? toActionSolution(top) : null,
    notes: top ? top.notes : [],
    empty_reason: solve.status === 'empty' ? (solve.emptyReason ?? 'No valid route satisfies all active constraints.') : null,
  };
}

/**
 * Serializes BrainTop1Payload into the exact nonce-delimited action-oriented block
 * consumed by Task B (Qwen3.5-0.8B) — domain-solver-ranking §2.2.
 */
export function serializeBrainPayload(
  payload: BrainTop1Payload,
  nonce: string = generateHexNonce()
): string {
  const lines: string[] = [
    `<SOLVER_RESULT nonce="${nonce}">`,
    `INTENT: ${payload.intent}`,
    `STATUS: ${payload.status}`,
  ];

  if (payload.status === 'ok') {
    const remaining = payload.total_solutions - 1;
    const suffix =
      remaining > 0
        ? ` (showing best 1; remaining ${remaining} available in Eyes)`
        : ' (showing best 1)';
    lines.push(`TOTAL_SOLUTIONS: ${payload.total_solutions}${suffix}`);
  } else {
    lines.push('TOTAL_SOLUTIONS: 0 (showing 0)');
  }

  lines.push(`ACTIVE_CONSTRAINTS: ${payload.active_constraints.join(', ')}`);

  if (payload.status === 'ok' && payload.top_solution) {
    lines.push(payload.top_solution.headline);
    for (const step of payload.top_solution.steps) {
      lines.push(`  ${step}`);
    }
    if (payload.notes.length > 0) {
      lines.push('NOTES:');
      for (const note of payload.notes) {
        lines.push(`  - ${note}`);
      }
    }
  } else {
    lines.push(`EMPTY_REASON: ${payload.empty_reason ?? 'No valid route found.'}`);
  }

  lines.push('</SOLVER_RESULT>');
  return lines.join('\n');
}

/**
 * Deterministic Top-1 signature matching domain-eval-and-cli §2.2.
 */
export function computeTop1Signature(
  solve: Pick<SolveResponse, 'intent' | 'status' | 'solutions'>
): string | null {
  if (solve.status === 'empty' || solve.solutions.length === 0) {
    return null;
  }
  const top = solve.solutions[0]!;
  if (top.kind === 'evolution_path') {
    return `ep:${(top as RankedEvolutionPathSolution).path.map((n) => n.slug).join('>')}`;
  }
  if (top.kind === 'egg_bridge') {
    const eb = top as RankedEggBridgeSolution;
    const [a, b] = [eb.groupA.slug, eb.groupB.slug].sort();
    return `eb:${a}:${b}:${eb.bridge.baseStageSlug}`;
  }

  const bp = top as RankedBreedingPlanSolution;
  if (bp.subKind === 'hatch_booster') {
    return `hb:${bp.target.baseStageSlug}:${bp.hatchBoosterAbility?.slug ?? 'unknown'}`;
  }
  if (bp.subKind === 'egg_move' || bp.subKind === 'mirror_herb') {
    const method =
      bp.subKind === 'mirror_herb'
        ? 'mirror-herb'
        : bp.donorSpecialItem === 'light-ball'
          ? 'light-ball'
          : (bp.donorLearnMethod ?? 'level-up');
    return `bp:${bp.target.slug}:${bp.move?.slug ?? 'none'}:${bp.donor?.baseStageSlug ?? 'none'}:h${bp.hopCount}:${method}`;
  }
  const partnerSlug = bp.partner?.slug ?? (bp.usesDitto ? 'ditto' : 'none');
  const natureSlug = bp.natureResult?.slug ?? 'none';
  const abilitySlug = bp.abilityResult?.slug ?? 'none';
  return `bn:${bp.target.slug}:${partnerSlug}:${natureSlug}:${abilitySlug}`;
}
