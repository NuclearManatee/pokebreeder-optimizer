import {
  DEFAULT_SETTINGS,
  getBreedingPlanSubMode,
  type BreederQueryIR,
  type SessionSettings,
} from '../contracts/query-ir.js';
import { getCanonicalEntityName } from './entity-resolver.js';

function appendConstraintOverrides(
  lines: string[],
  ir: BreederQueryIR,
  sessionSettings: SessionSettings,
  allowed: { mirrorHerb?: boolean; ditto?: boolean; trade?: boolean; evoItems?: boolean; exclude?: boolean }
): void {
  if (allowed.mirrorHerb && ir.constraints.allowMirrorHerb !== sessionSettings.allowMirrorHerb) {
    lines.push(`mirror_herb: ${ir.constraints.allowMirrorHerb ? 'allow' : 'forbid'}`);
  }
  if (allowed.ditto && ir.constraints.allowDitto !== sessionSettings.allowDitto) {
    lines.push(`ditto: ${ir.constraints.allowDitto ? 'allow' : 'forbid'}`);
  }
  if (allowed.trade && ir.constraints.forbidTrade !== sessionSettings.forbidTrade) {
    lines.push(`trade: ${ir.constraints.forbidTrade ? 'forbid' : 'allow'}`);
  }
  if (allowed.evoItems && ir.constraints.forbidEvoItems !== sessionSettings.forbidEvoItems) {
    lines.push(`evo_items: ${ir.constraints.forbidEvoItems ? 'forbid' : 'allow'}`);
  }
  if (allowed.exclude && ir.constraints.excludedFamilies.length > 0) {
    const names = ir.constraints.excludedFamilies
      .slice(0, 5)
      .map((slug) => getCanonicalEntityName('pokemon', slug));
    lines.push(`exclude: ${names.join(', ')}`);
  }
}

/**
 * Serializes a BreederQueryIR into canonical Form A flat DSL text,
 * emitting only constraint overrides that differ from SessionSettings.
 */
export function formatDsl(
  ir: BreederQueryIR,
  sessionSettings: SessionSettings = DEFAULT_SETTINGS
): string {
  const lines: string[] = [`intent: ${ir.intent}`];

  if (ir.intent === 'abstain') {
    lines.push(`reason: ${ir.abstainReason ?? 'off_topic'}`);
    return lines.join('\n');
  }

  if (ir.intent === 'egg_bridge') {
    if (ir.entities.groupA) {
      lines.push(`group_a: ${getCanonicalEntityName('egg_group', ir.entities.groupA)}`);
    }
    if (ir.entities.groupB) {
      lines.push(`group_b: ${getCanonicalEntityName('egg_group', ir.entities.groupB)}`);
    }
    appendConstraintOverrides(lines, ir, sessionSettings, {
      trade: true,
      evoItems: true,
      exclude: true,
    });
    return lines.join('\n');
  }

  if (ir.intent === 'evolution_path') {
    if (ir.entities.fromPokemon) {
      lines.push(`from: ${getCanonicalEntityName('pokemon', ir.entities.fromPokemon)}`);
    }
    if (ir.entities.toPokemon) {
      lines.push(`to: ${getCanonicalEntityName('pokemon', ir.entities.toPokemon)}`);
    }
    appendConstraintOverrides(lines, ir, sessionSettings, {
      trade: true,
      evoItems: true,
      exclude: true,
    });
    return lines.join('\n');
  }

  // breeding_plan
  // B02-L01: the compile-time sub-mode is derived from entities plus the
  // ActiveQueryDraft subMode hint, so a hatch-booster-hinted draft with empty
  // entities serializes to parseable DSL instead of bare `intent: breeding_plan`.
  const subMode = getBreedingPlanSubMode(ir);

  if (subMode === 'hatch_booster') {
    lines.push('hatch_booster: true');
    appendConstraintOverrides(lines, ir, sessionSettings, {
      trade: true,
      evoItems: true,
      exclude: true,
    });
    return lines.join('\n');
  }

  if (ir.entities.targetPokemon) {
    lines.push(`target: ${getCanonicalEntityName('pokemon', ir.entities.targetPokemon)}`);
    if (ir.entities.partnerPokemon) {
      lines.push(`partner: ${getCanonicalEntityName('pokemon', ir.entities.partnerPokemon)}`);
      appendConstraintOverrides(lines, ir, sessionSettings, {
        ditto: true,
        trade: true,
        evoItems: true,
      });
      return lines.join('\n');
    }

    if (ir.entities.move) {
      lines.push(`move: ${getCanonicalEntityName('move', ir.entities.move)}`);
    }
    if (ir.entities.ability) {
      lines.push(
        ir.entities.ability.kind === 'hidden'
          ? 'ability: hidden'
          : `ability: ${getCanonicalEntityName('ability', ir.entities.ability.slug)}`
      );
    }
    if (ir.entities.nature) {
      lines.push(`nature: ${getCanonicalEntityName('nature', ir.entities.nature)}`);
    } else {
      if (ir.entities.natureUp) lines.push(`nature_up: ${ir.entities.natureUp}`);
      if (ir.entities.natureDown) lines.push(`nature_down: ${ir.entities.natureDown}`);
    }
    appendConstraintOverrides(lines, ir, sessionSettings, {
      mirrorHerb: true,
      ditto: true,
      trade: true,
      evoItems: true,
      exclude: true,
    });
    return lines.join('\n');
  }

  // Pure Nature Lookup
  if (ir.entities.nature) {
    lines.push(`nature: ${getCanonicalEntityName('nature', ir.entities.nature)}`);
  } else {
    if (ir.entities.natureUp) lines.push(`nature_up: ${ir.entities.natureUp}`);
    if (ir.entities.natureDown) lines.push(`nature_down: ${ir.entities.natureDown}`);
  }
  // B02-L15: constraint overrides are part of the round-trip for nature-lookup
  // IRs too (the parser branch accepts the same constraint keys).
  appendConstraintOverrides(lines, ir, sessionSettings, {
    mirrorHerb: true,
    ditto: true,
    trade: true,
    evoItems: true,
    exclude: true,
  });
  return lines.join('\n');
}
