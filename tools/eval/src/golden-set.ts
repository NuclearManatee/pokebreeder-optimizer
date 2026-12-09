#!/usr/bin/env node
/**
 * B05 Phase A · Golden Eval Set authoring & validation helper.
 *
 * The human authors `user_query` + `gold_dsl` (+ category/intent/settings);
 * this helper deterministically fills `gold_ir`, `expected_status`,
 * `expected_total_solutions` and `expected_top1_signature` from
 * `packages/core` on `data/pokedex.rl`, validates every record against
 * `contracts/schemas/golden-eval.schema.json`, enforces the coverage matrix
 * (`docs/domains/eval-and-cli.md` §2.2), and optionally runs the same
 * disjointness checks that `B03b QG3` enforces.
 *
 * Usage:
 *   npm run golden:validate -w tools/eval                  # validate + enrich in memory
 *   npm run golden:validate -w tools/eval -- --write       # enrich in place (only if ok)
 *   npm run golden:validate -w tools/eval -- --check       # fail on drift from stored derived fields
 *   npm run golden:validate -w tools/eval -- --vs artifacts/datasets/pilot/train.jsonl
 *   npm run golden:validate -w tools/eval -- --file path --min 200
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import {
  computeTop1Signature,
  DEFAULT_SETTINGS,
  parseDsl,
  solveBreederQuery,
  type BreederQueryIR,
  type SessionSettings,
  type SolveResponse,
} from '@pokebreeder/core';
import { createRelateGraphRunner } from '@pokebreeder/relate-node';
import {
  buildNgrams,
  extractEntityPairKey,
  GOLDEN_NEAR_DUP_THRESHOLD,
  ICONIC_DEMO_PAIRS,
  jaccardSimilarity,
  normalizeQueryKey,
} from '../../synth/src/sampler/dedup.ts';

export const GOLDEN_CATEGORIES = [
  'direct',
  'multi_constraint',
  'colloquial_slang',
  'impossible_empty',
  'out_of_scope_abstain',
  'multi_hop_hard',
  'in_domain_utility',
] as const;
export const GOLDEN_INTENTS = ['breeding_plan', 'evolution_path', 'egg_bridge', 'abstain'] as const;

/** Exact per-category quotas from `docs/domains/eval-and-cli.md` §2.2. */
export const GOLDEN_CATEGORY_QUOTAS: Record<(typeof GOLDEN_CATEGORIES)[number], number> = {
  direct: 40,
  multi_constraint: 55,
  colloquial_slang: 40,
  impossible_empty: 35,
  out_of_scope_abstain: 35,
  multi_hop_hard: 25,
  in_domain_utility: 20,
};
export const GOLDEN_TOTAL_TARGET = 250;

export interface GoldenRawEntry {
  id: string;
  category: string;
  expected_intent: string;
  user_query: string;
  session_settings?: SessionSettings;
  gold_dsl: string;
  must_cite_notes?: string[];
  [extra: string]: unknown;
}

export interface GoldenEnrichedEntry extends GoldenRawEntry {
  session_settings: SessionSettings;
  gold_ir: BreederQueryIR;
  expected_status: 'ok' | 'empty' | 'abstain';
  expected_total_solutions: number;
  expected_top1_signature: string | null;
  must_cite_notes: string[];
}

export interface GoldenDisjointnessInput {
  /** Every user query in the synthetic split (exact + near-duplicate check). */
  queries: string[];
  /** Canonical entity-pair keys present in `train`. */
  pairKeys: Set<string>;
}

export type HopBucket = 'h0' | 'h1' | 'h2' | 'h3';

export interface GoldenValidationStats {
  total: number;
  byCategory: Record<string, number>;
  byIntent: Record<string, number>;
  pairKeys: number;
  holdoutTarget: number;
  hopCounts: Record<HopBucket, number>;
  featureCounts: Record<string, number>;
  abstainReasons: Record<string, number>;
  nonDefaultSettings: number;
  pureInheritance: number;
  settingsInducedEmpty: number;
  holdoutUnseenRatio: number | null;
}

export interface GoldenValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  enriched: GoldenEnrichedEntry[];
  stats: GoldenValidationStats;
}

export interface GoldenValidationOptions {
  solve?: (ir: BreederQueryIR) => Promise<SolveResponse>;
  minCases?: number;
  requireCoverage?: boolean;
  verbose?: boolean;
  /** When provided, every enriched record is Ajv-validated against this schema. */
  schema?: object;
  /** When provided, run the same exact/near/pair-holdout checks as B03b QG3. */
  disjointness?: GoldenDisjointnessInput;
  /** Compare stored derived fields with recomputed ones and fail on drift. */
  checkDerived?: boolean;
}

const ID_RE = /^gold_[0-9]{3,}$/;

const SIGNATURE_PATTERNS = {
  bp: /^bp:[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]+:h[0-3]:(level-up|machine|tutor|light-ball|mirror-herb)$/,
  bn: /^bn:[a-z0-9-]+:(none|ditto|[a-z0-9-]+):(none|[a-z0-9-]+):(none|[a-z0-9-]+)$/,
  hb: /^hb:[a-z0-9-]+:[a-z0-9-]+$/,
  ep: /^ep:[a-z0-9-]+(>[a-z0-9-]+)+$/,
  eb: /^eb:[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]+$/,
} as const;

type SignaturePrefix = keyof typeof SIGNATURE_PATTERNS;

const BABY_SLUGS = new Set([
  'pichu',
  'riolu',
  'munchlax',
  'azurill',
  'bonsly',
  'happiny',
  'chingling',
  'cleffa',
  'magby',
  'tyrogue',
  'elekid',
  'smoochum',
  'mime-jr',
  'igglybuff',
  'togepi',
  'mantyke',
  'budew',
  'wynaut',
]);

const MONO_SEX_FAMILIES = ['indeedee', 'meowstic', 'oinkologne', 'basculegion'];

const REGIONAL_SLUG_RE = /-(?:alola|galar|hisui|paldea)$/;
const REGIONAL_WORD_RE = /\b(?:alolan|galarian|hisuian|paldean)\b/i;

const DERIVED_FIELDS = [
  'gold_ir',
  'expected_status',
  'expected_total_solutions',
  'expected_top1_signature',
] as const;

function hasDslLine(dsl: string, key: string): boolean {
  return new RegExp(`^${key}:`, 'm').test(dsl);
}

function signaturePrefix(signature: string | null): SignaturePrefix | null {
  if (!signature) return null;
  const head = signature.slice(0, 2);
  return head === 'bp' || head === 'bn' || head === 'hb' || head === 'ep' || head === 'eb' ? head : null;
}

function hopFromSignature(signature: string | null): HopBucket | null {
  const match = signature?.match(/:h([0-3]):/);
  return match ? (`h${match[1]}` as HopBucket) : null;
}

function isNatureLookup(ir: BreederQueryIR): boolean {
  return (
    ir.intent === 'breeding_plan' &&
    !ir.entities.targetPokemon &&
    !ir.entities.hatchBooster &&
    Boolean(ir.entities.nature || ir.entities.natureUp || ir.entities.natureDown)
  );
}

function irSlugs(ir: BreederQueryIR): string[] {
  const e = ir.entities;
  const slugs: string[] = [];
  for (const value of [
    e.targetPokemon,
    e.partnerPokemon,
    e.move,
    e.nature,
    e.fromPokemon,
    e.toPokemon,
    e.groupA,
    e.groupB,
  ]) {
    if (value) slugs.push(value);
  }
  if (e.ability?.kind === 'named') slugs.push(e.ability.slug);
  return slugs;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value);
}

function countFeatures(enriched: GoldenEnrichedEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  const bump = (key: string, by = 1): void => {
    counts[key] = (counts[key] ?? 0) + by;
  };

  for (const entry of enriched) {
    const ir = entry.gold_ir;
    const sig = entry.expected_top1_signature;
    const slugs = irSlugs(ir);
    const haystack = `${entry.user_query} ${entry.gold_dsl}`.toLowerCase();

    if (hasDslLine(entry.gold_dsl, 'mirror_herb')) bump('mirrorHerbDsl');
    if (sig?.includes(':mirror-herb')) bump('mirrorHerbSigs');
    if (hasDslLine(entry.gold_dsl, 'ditto')) bump('dittoDsl');
    if (hasDslLine(entry.gold_dsl, 'ditto') && /^ditto: forbid$/m.test(entry.gold_dsl)) bump('dittoForbidDsl');
    if (!ir.constraints.allowDitto) bump('dittoEffectiveForbid');
    if (slugs.includes('ditto')) {
      bump('dittoFamily');
      if (entry.expected_status === 'empty') bump('dittoFamilyEmpty');
    }
    if (hasDslLine(entry.gold_dsl, 'trade')) bump('tradeDsl');
    if (/^trade: forbid$/m.test(entry.gold_dsl)) bump('tradeForbidDsl');
    if (ir.constraints.forbidTrade) bump('tradeEffectiveForbid');
    if (/^evo_items: forbid$/m.test(entry.gold_dsl)) bump('evoItemsForbidDsl');
    if (ir.constraints.forbidEvoItems) bump('evoItemsEffectiveForbid');
    if (ir.constraints.excludedFamilies.length > 0) bump('excludedFamilies');

    if (ir.entities.ability?.kind === 'hidden') {
      bump('hiddenAbility');
      if (entry.expected_status === 'empty') bump('hiddenAbilityEmpty');
    }

    const babyHit = slugs.some((slug) => BABY_SLUGS.has(slug));
    if (babyHit || [...BABY_SLUGS].some((slug) => haystack.includes(slug))) bump('babyCases');
    if (ir.entities.partnerPokemon && (babyHit || BABY_SLUGS.has(ir.entities.partnerPokemon))) {
      bump('babyPartnerBranch');
    }
    if (babyHit && entry.expected_status === 'empty') bump('babyBlockedEmpty');

    const regionalHit =
      slugs.some((slug) => REGIONAL_SLUG_RE.test(slug)) || REGIONAL_WORD_RE.test(entry.user_query);
    if (regionalHit) bump('regionalCases');
    if (entry.must_cite_notes.includes('regional_everstone')) bump('regionalEverstoneNotes');
    if (slugs.some((slug) => MONO_SEX_FAMILIES.some((family) => slug.startsWith(`${family}-`)))) {
      bump('monoSexDimorph');
    }
    if (sig?.includes(':light-ball') || entry.must_cite_notes.includes('light_ball') || /light ball/i.test(entry.user_query)) {
      bump('lightBallCases');
    }

    if (sig?.startsWith('hb:')) {
      bump('hatchBoosterSigs');
      const ability = sig.split(':')[2];
      if (ability) counts[`hbAbility:${ability}`] = 1;
    }
    if (isNatureLookup(ir)) bump('natureLookups');
    if (ir.entities.partnerPokemon) bump('partnerBranch');

    const hop = hopFromSignature(sig);
    if (hop) bump(`hop:${hop}`);
    if (entry.category === 'multi_hop_hard' && (hop === 'h2' || hop === 'h3')) bump('multiHopHard23');

    const nonDefaultPolicies = (
      [
        ['mirror_herb', 'allowMirrorHerb'],
        ['ditto', 'allowDitto'],
        ['trade', 'forbidTrade'],
        ['evo_items', 'forbidEvoItems'],
      ] as const
    ).filter(([, setting]) => entry.session_settings[setting] !== DEFAULT_SETTINGS[setting]);
    if (nonDefaultPolicies.length > 0) bump('nonDefaultPolicyCases');
    if (nonDefaultPolicies.some(([dslKey]) => !hasDslLine(entry.gold_dsl, dslKey))) bump('pureInheritance');
    if (
      nonDefaultPolicies.length > 0 &&
      entry.expected_status === 'empty'
    ) {
      bump('settingsInducedEmpty');
    }
  }

  counts.hatchBoosterAbilities = Object.keys(counts).filter((key) => key.startsWith('hbAbility:')).length;
  return counts;
}

function countAbstainReasons(enriched: GoldenEnrichedEntry[]): Record<string, number> {
  const reasons: Record<string, number> = {};
  for (const entry of enriched) {
    if (entry.gold_ir.intent !== 'abstain') continue;
    const reason = entry.gold_ir.abstainReason ?? '<missing>';
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  return reasons;
}

function validateSignatures(
  entry: GoldenEnrichedEntry,
  errors: string[],
  label: string
): void {
  const ir = entry.gold_ir;
  const sig = entry.expected_top1_signature;
  if (ir.intent === 'abstain') {
    if (sig !== null) errors.push(`${label}: abstain case must have expected_top1_signature null`);
    return;
  }
  if (entry.expected_status === 'ok' && sig === null) {
    errors.push(`${label}: expected_status "ok" requires a non-null expected_top1_signature`);
    return;
  }
  if (sig === null) return;
  const prefix = signaturePrefix(sig);
  if (!prefix) {
    errors.push(`${label}: unrecognized signature prefix in "${sig}"`);
    return;
  }
  if (!SIGNATURE_PATTERNS[prefix].test(sig)) {
    errors.push(`${label}: signature "${sig}" does not match ${prefix} format`);
  }
  const allowed: SignaturePrefix[] =
    ir.intent === 'breeding_plan' ? ['bp', 'bn', 'hb'] : ir.intent === 'evolution_path' ? ['ep'] : ['eb'];
  if (!allowed.includes(prefix)) {
    errors.push(`${label}: signature prefix "${prefix}" does not match intent "${ir.intent}"`);
  }
  if (prefix === 'eb') {
    const parts = sig.split(':');
    const groupA = parts[1];
    const groupB = parts[2];
    if (groupA && groupB && groupA > groupB) {
      errors.push(`${label}: egg_bridge signature groups must be lexicographically sorted (${groupA} > ${groupB})`);
    }
  }
}

function runDisjointness(
  enriched: GoldenEnrichedEntry[],
  input: GoldenDisjointnessInput,
  errors: string[],
  warnings: string[]
): number | null {
  const trainQueries = new Set(input.queries.map((query) => normalizeQueryKey(query)));
  const trainGrams = input.queries.map((query) => buildNgrams(query));

  for (const entry of enriched) {
    const normalized = normalizeQueryKey(entry.user_query);
    if (trainQueries.has(normalized)) {
      errors.push(`${entry.id}: exact user_query overlap with a synthetic split row`);
    }
    const grams = buildNgrams(entry.user_query);
    if (trainGrams.some((trainGram) => jaccardSimilarity(grams, trainGram) >= GOLDEN_NEAR_DUP_THRESHOLD)) {
      errors.push(`${entry.id}: near-duplicate user_query overlap with a synthetic split row`);
    }
  }

  const goldenPairs = new Set<string>();
  for (const entry of enriched) {
    const key = extractEntityPairKey(entry.gold_ir);
    if (key && !ICONIC_DEMO_PAIRS.has(key)) goldenPairs.add(key);
  }
  if (goldenPairs.size === 0) {
    warnings.push('No golden entity pairs to check for unseen-pair holdout.');
    return null;
  }
  let unseen = 0;
  for (const pair of goldenPairs) if (!input.pairKeys.has(pair)) unseen++;
  const ratio = Number((unseen / goldenPairs.size).toFixed(4));
  if (ratio < 0.35) {
    errors.push(
      `Golden eval unseen entity-pair holdout ratio (${(ratio * 100).toFixed(1)}%) is below ~35% target.`
    );
  }
  return ratio;
}

function assertCoverage(
  stats: GoldenValidationStats,
  enriched: GoldenEnrichedEntry[],
  errors: string[],
  warnings: string[]
): void {
  const f = stats.featureCounts;
  const min = (key: string, threshold: number, label: string): void => {
    const value = f[key] ?? 0;
    if (value < threshold) errors.push(`${label}: ${value} < required minimum ${threshold}`);
  };

  const minWarn = (key: string, threshold: number, label: string): void => {
    const value = f[key] ?? 0;
    if (value < threshold) warnings.push(`${label}: ${value} below advisory target ${threshold}`);
  };

  // Hop histogram (bp signatures only; ep/eb/bn carry no hop count).
  // h0/h1 are advisory regression guards; only the 2-3 hop coverage is spec-mandated (§2.2 cat. 6).
  if (stats.hopCounts.h0 < 20) warnings.push(`Hop histogram: h0=${stats.hopCounts.h0} below advisory target 20`);
  if (stats.hopCounts.h1 < 35) warnings.push(`Hop histogram: h1=${stats.hopCounts.h1} below advisory target 35`);
  if (stats.hopCounts.h2 < 3) errors.push(`Hop histogram: h2=${stats.hopCounts.h2} < 3`);
  if (stats.hopCounts.h3 < 2) errors.push(`Hop histogram: h3=${stats.hopCounts.h3} < 2`);
  if (stats.hopCounts.h2 < 4) warnings.push(`Hop histogram: h2=${stats.hopCounts.h2} below target 4`);
  if (stats.hopCounts.h3 < 3) warnings.push(`Hop histogram: h3=${stats.hopCounts.h3} below target 3`);
  min('multiHopHard23', 4, 'multi_hop_hard 2-3 hop top-1 cases');

  min('mirrorHerbDsl', 20, 'Mirror Herb DSL lines');
  min('mirrorHerbSigs', 8, 'Mirror Herb top-1 signatures');
  min('dittoForbidDsl', 15, 'Ditto forbid DSL lines');
  min('dittoEffectiveForbid', 20, 'effective allowDitto=false cases');
  min('dittoFamily', 2, 'Ditto-target family cases');
  min('dittoFamilyEmpty', 1, 'Ditto-target family empty cases');
  min('tradeForbidDsl', 20, 'trade forbid DSL lines');
  min('tradeEffectiveForbid', 20, 'effective forbidTrade cases');
  min('evoItemsForbidDsl', 15, 'evo_items forbid DSL lines');
  min('evoItemsEffectiveForbid', 15, 'effective forbidEvoItems cases');
  min('excludedFamilies', 20, 'excludedFamilies cases');
  minWarn('hiddenAbility', 13, 'hidden-ability cases');
  min('hiddenAbilityEmpty', 1, 'hidden-ability empty cases');
  min('babyCases', 10, 'Baby Pokémon cases');
  min('babyPartnerBranch', 2, 'Baby partner-branch cases');
  min('babyBlockedEmpty', 1, 'blocked Baby empty cases');
  min('regionalCases', 15, 'regional-form cases');
  min('regionalEverstoneNotes', 6, 'regional Everstone notes');
  min('monoSexDimorph', 8, 'mono-sex dimorphism cases');
  min('lightBallCases', 2, 'Light Ball cases');
  min('hatchBoosterSigs', 4, 'Hatch Booster top-1 signatures');
  if ((f.hatchBoosterAbilities ?? 0) < 3) {
    warnings.push(`Hatch Booster ability variety: ${f.hatchBoosterAbilities ?? 0}/3 distinct abilities`);
  }
  min('natureLookups', 8, 'pure nature lookup cases');
  min('partnerBranch', 14, 'partner: branch cases');

  // Settings overrides (maxHops has no DSL token, so session_settings is the only path).
  const maxHops1 = enriched.filter((e) => e.session_settings.maxHops === 1).length;
  const maxHops2 = enriched.filter((e) => e.session_settings.maxHops === 2).length;
  if (maxHops1 < 2) errors.push(`maxHops=1 override cases: ${maxHops1} < 2`);
  if (maxHops2 < 2) errors.push(`maxHops=2 override cases: ${maxHops2} < 2`);
  if (stats.nonDefaultSettings < 8) {
    errors.push(`non-default session_settings cases: ${stats.nonDefaultSettings} < 8`);
  }
  if (stats.pureInheritance < 2) {
    errors.push(`pure settings-inheritance cases: ${stats.pureInheritance} < 2`);
  }
  if (stats.settingsInducedEmpty < 2) {
    errors.push(`settings-induced empty cases: ${stats.settingsInducedEmpty} < 2`);
  }

  // Every absent policy DSL line must inherit the matching session setting.
  for (const entry of enriched) {
    const pairs = [
      ['mirror_herb', 'allowMirrorHerb'],
      ['ditto', 'allowDitto'],
      ['trade', 'forbidTrade'],
      ['evo_items', 'forbidEvoItems'],
    ] as const;
    for (const [dslKey, setting] of pairs) {
      if (!hasDslLine(entry.gold_dsl, dslKey) && entry.gold_ir.constraints[setting] !== entry.session_settings[setting]) {
        errors.push(
          `${entry.id}: inherited ${dslKey} (${entry.gold_ir.constraints[setting]}) != session setting (${entry.session_settings[setting]})`
        );
      }
    }
  }

  // Abstain split: ~18 near-boundary vs ~17 hard out-of-scope.
  const reasons = stats.abstainReasons;
  const nearBoundary = (reasons.battle_stats ?? 0) + (reasons.unsupported_gen ?? 0) + (reasons.multi_move ?? 0);
  const offTopic = reasons.off_topic ?? 0;
  if ((reasons.battle_stats ?? 0) < 8) errors.push(`abstain battle_stats: ${reasons.battle_stats ?? 0} < 8`);
  if ((reasons.unsupported_gen ?? 0) < 5) errors.push(`abstain unsupported_gen: ${reasons.unsupported_gen ?? 0} < 5`);
  if ((reasons.multi_move ?? 0) < 4) errors.push(`abstain multi_move: ${reasons.multi_move ?? 0} < 4`);
  if (offTopic < 15) errors.push(`abstain off_topic: ${offTopic} < 15`);
  if (nearBoundary < 16 || nearBoundary > 20) {
    errors.push(`abstain near-boundary count: ${nearBoundary} outside [16, 20]`);
  }
  if (offTopic < 15 || offTopic > 19) errors.push(`abstain off_topic count: ${offTopic} outside [15, 19]`);

  // Signature repetition is a warning (except nature lookups, which repeat by design).
  const bySignature = new Map<string, string[]>();
  for (const entry of enriched) {
    const sig = entry.expected_top1_signature;
    if (!sig || isNatureLookup(entry.gold_ir)) continue;
    const ids = bySignature.get(sig) ?? [];
    ids.push(entry.id);
    bySignature.set(sig, ids);
  }
  for (const [sig, ids] of bySignature) {
    if (ids.length > 2) warnings.push(`Signature "${sig}" repeats ${ids.length} times (${ids.join(', ')})`);
  }
}

export function loadGoldenEntries(filePath: string): GoldenRawEntry[] {
  return readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line) as GoldenRawEntry;
      } catch (err) {
        throw new Error(`${filePath}:${index + 1}: invalid JSON: ${String(err)}`);
      }
    });
}

export async function validateAndEnrichGoldenEntries(
  raw: GoldenRawEntry[],
  options: GoldenValidationOptions = {}
): Promise<GoldenValidationResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const enriched: GoldenEnrichedEntry[] = [];
  const byCategory: Record<string, number> = {};
  const byIntent: Record<string, number> = {};
  const ids = new Set<string>();
  const queries: Array<{ id: string; grams: Set<string> }> = [];
  const pairs = new Set<string>();
  const minCases = options.minCases ?? GOLDEN_TOTAL_TARGET;
  const hopCounts: Record<HopBucket, number> = { h0: 0, h1: 0, h2: 0, h3: 0 };

  const schemaValidator =
    options.schema !== undefined
      ? new Ajv2020({ allErrors: true, strict: false }).compile(options.schema)
      : null;

  for (const entry of raw) {
    const label = entry.id || '<missing id>';
    if (!ID_RE.test(entry.id ?? '')) errors.push(`${label}: id must match ${ID_RE}`);
    if (ids.has(entry.id)) errors.push(`${label}: duplicate id`);
    ids.add(entry.id);
    if (!GOLDEN_CATEGORIES.includes(entry.category as (typeof GOLDEN_CATEGORIES)[number])) {
      errors.push(`${label}: invalid category "${entry.category}"`);
    }
    if (!GOLDEN_INTENTS.includes(entry.expected_intent as (typeof GOLDEN_INTENTS)[number])) {
      errors.push(`${label}: invalid expected_intent "${entry.expected_intent}"`);
    }
    if (!entry.user_query || entry.user_query.trim().length < 3) errors.push(`${label}: user_query too short`);
    if (!entry.gold_dsl || entry.gold_dsl.trim().length < 10) errors.push(`${label}: gold_dsl too short`);
    if (!Array.isArray(entry.must_cite_notes ?? [])) errors.push(`${label}: must_cite_notes must be an array`);

    const settings: SessionSettings = { ...DEFAULT_SETTINGS, ...(entry.session_settings ?? {}) };
    let ir: BreederQueryIR;
    try {
      ir = parseDsl(entry.gold_dsl, settings);
    } catch (err) {
      errors.push(`${label}: gold_dsl does not parse: ${String(err)}`);
      continue;
    }

    if (ir.intent !== entry.expected_intent) {
      errors.push(`${label}: gold_dsl intent "${ir.intent}" != expected_intent "${entry.expected_intent}"`);
    }

    let expectedStatus: 'ok' | 'empty' | 'abstain';
    let expectedTotal = 0;
    let signature: string | null = null;

    if (ir.intent === 'abstain') {
      expectedStatus = 'abstain';
    } else {
      if (!options.solve) {
        errors.push(`${label}: no solver provided for non-abstain case`);
        continue;
      }
      if (options.verbose) console.log(`[golden] solving ${label} (${ir.intent})`);
      let solve: SolveResponse;
      try {
        solve = await options.solve(ir);
      } catch (err) {
        errors.push(`${label}: solve failed: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      expectedStatus = solve.status === 'ok' ? 'ok' : 'empty';
      expectedTotal = solve.total_solutions;
      signature = computeTop1Signature(solve);
      if (entry.category === 'impossible_empty' && solve.status !== 'empty') {
        errors.push(`${label}: category impossible_empty requires solver status "empty", got "${solve.status}"`);
      }
    }

    byCategory[entry.category] = (byCategory[entry.category] ?? 0) + 1;
    byIntent[ir.intent] = (byIntent[ir.intent] ?? 0) + 1;
    const pairKey = extractEntityPairKey(ir);
    if (pairKey) pairs.add(pairKey);
    const hop = hopFromSignature(signature);
    if (hop) hopCounts[hop] += 1;

    const grams = buildNgrams(entry.user_query);
    for (const previous of queries) {
      if (jaccardSimilarity(grams, previous.grams) >= GOLDEN_NEAR_DUP_THRESHOLD) {
        errors.push(`${label}: near-duplicate user_query with ${previous.id}`);
        break;
      }
    }
    queries.push({ id: entry.id, grams });

    const enrichedEntry: GoldenEnrichedEntry = {
      ...entry,
      session_settings: settings,
      gold_ir: JSON.parse(JSON.stringify(ir)) as BreederQueryIR,
      expected_status: expectedStatus,
      expected_total_solutions: expectedTotal,
      expected_top1_signature: signature,
      must_cite_notes: entry.must_cite_notes ?? [],
    };

    validateSignatures(enrichedEntry, errors, label);

    if (options.checkDerived) {
      for (const field of DERIVED_FIELDS) {
        if (!(field in entry)) {
          errors.push(`${label}: missing derived field "${field}" (run --write)`);
          continue;
        }
        const stored = canonicalJson(entry[field]);
        const computed = canonicalJson(enrichedEntry[field]);
        if (stored !== computed) {
          errors.push(`${label}: derived field "${field}" is stale (stored ${stored}, computed ${computed})`);
        }
      }
      const storedSettings = canonicalJson(entry.session_settings ?? DEFAULT_SETTINGS);
      if (storedSettings !== canonicalJson(settings)) {
        errors.push(`${label}: session_settings incomplete or stale (stored ${storedSettings})`);
      }
    }

    if (schemaValidator && !schemaValidator(enrichedEntry)) {
      for (const issue of schemaValidator.errors ?? []) {
        errors.push(`${label}: schema ${issue.instancePath || '/'} ${issue.message ?? 'invalid'}`);
      }
    }

    enriched.push(enrichedEntry);
  }

  if (raw.length < minCases) {
    errors.push(`Golden set has ${raw.length} cases; minimum is ${minCases}.`);
  }
  if (raw.length > GOLDEN_TOTAL_TARGET) {
    errors.push(`Golden set has ${raw.length} cases; maximum is ${GOLDEN_TOTAL_TARGET}.`);
  }

  if (options.requireCoverage !== false) {
    for (const category of GOLDEN_CATEGORIES) {
      const expected = GOLDEN_CATEGORY_QUOTAS[category];
      const actual = byCategory[category] ?? 0;
      if (actual !== expected) errors.push(`Category "${category}": ${actual} cases, expected exactly ${expected}.`);
    }
    for (const intent of GOLDEN_INTENTS) {
      if (!byIntent[intent]) errors.push(`Golden set is missing intent "${intent}".`);
    }
    if ((byIntent.breeding_plan ?? 0) < 140) errors.push(`breeding_plan intent: ${byIntent.breeding_plan ?? 0} < 140`);
    if ((byIntent.evolution_path ?? 0) < 25) errors.push(`evolution_path intent: ${byIntent.evolution_path ?? 0} < 25`);
    if ((byIntent.egg_bridge ?? 0) < 25) errors.push(`egg_bridge intent: ${byIntent.egg_bridge ?? 0} < 25`);
    const abstainOutside = enriched.filter(
      (entry) => entry.gold_ir.intent === 'abstain' && entry.category !== 'out_of_scope_abstain'
    );
    if (abstainOutside.length > 0) {
      errors.push(`Abstain intent outside out_of_scope_abstain: ${abstainOutside.map((entry) => entry.id).join(', ')}`);
    }
    const abstainCategoryWrong = enriched.filter(
      (entry) => entry.category === 'out_of_scope_abstain' && entry.gold_ir.intent !== 'abstain'
    );
    if (abstainCategoryWrong.length > 0) {
      errors.push(`out_of_scope_abstain cases without abstain intent: ${abstainCategoryWrong.map((entry) => entry.id).join(', ')}`);
    }
  }

  const featureCounts = countFeatures(enriched);
  const abstainReasons = countAbstainReasons(enriched);
  const stats: GoldenValidationStats = {
    total: enriched.length,
    byCategory,
    byIntent,
    pairKeys: pairs.size,
    holdoutTarget: Math.ceil(pairs.size * 0.4),
    hopCounts,
    featureCounts,
    abstainReasons,
    nonDefaultSettings: featureCounts.nonDefaultPolicyCases ?? 0,
    pureInheritance: featureCounts.pureInheritance ?? 0,
    settingsInducedEmpty: featureCounts.settingsInducedEmpty ?? 0,
    holdoutUnseenRatio: null,
  };

  if (pairs.size < 40) {
    warnings.push(`Only ${pairs.size} distinct entity pairs: the ~35% unseen-pair holdout is fragile below ~40 pairs.`);
  }

  if (options.requireCoverage !== false) {
    assertCoverage(stats, enriched, errors, warnings);
  }

  if (options.disjointness) {
    stats.holdoutUnseenRatio = runDisjointness(enriched, options.disjointness, errors, warnings);
  }

  return { ok: errors.length === 0, errors, warnings, enriched, stats };
}

/** Reads the user queries and canonical entity-pair keys from a synthetic split JSONL. */
export function loadDisjointnessInput(filePath: string): GoldenDisjointnessInput {
  const queries: string[] = [];
  const pairKeys = new Set<string>();
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as {
      task?: string;
      messages?: Array<{ content?: string }>;
    };
    const userQuery = row.messages?.[1]?.content;
    if (userQuery) queries.push(userQuery);
    if (row.task === 'dsl') {
      const dsl = row.messages?.[2]?.content;
      if (!dsl) continue;
      try {
        const key = extractEntityPairKey(parseDsl(dsl));
        if (key) pairKeys.add(key);
      } catch {
        // Ignore rows that do not parse; QG3 owns their validity.
      }
    }
  }
  return { queries, pairKeys };
}

function findRepoRoot(start: string): string {
  let current = resolve(start);
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(current, 'contracts', 'prompts.json')) && existsSync(join(current, 'data', 'pokedex.rl'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error(`Cannot locate repository root from ${start}`);
}

function printHelp(): void {
  console.log(`Golden Eval authoring helper
  --file <path>   Golden JSONL (default contracts/golden-eval.jsonl)
  --write         Enrich + rewrite the file in place when validation passes
  --check         Fail when stored derived fields drift from recomputed values
  --vs <path>     Synthetic split JSONL for the advisory B03b disjointness pre-check
  --min <n>       Minimum case count for authoring runs (default 250; max 250)
  --no-coverage   Skip the 7-category / 4-intent / feature coverage matrix
  --no-schema     Skip golden-eval.schema.json validation
  --verbose       Log each case before solving (useful to locate a failing case)
  -h, --help      Show help`);
}

async function main(argv: string[]): Promise<number> {
  let file = 'contracts/golden-eval.jsonl';
  let write = false;
  let check = false;
  let min = GOLDEN_TOTAL_TARGET;
  let coverage = true;
  let schema = true;
  let verbose = false;
  let vs: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--file') file = argv[++i] ?? file;
    else if (arg === '--write') write = true;
    else if (arg === '--check') check = true;
    else if (arg === '--vs') vs = argv[++i] ?? null;
    else if (arg === '--min') min = Number(argv[++i] ?? min);
    else if (arg === '--no-coverage') coverage = false;
    else if (arg === '--no-schema') schema = false;
    else if (arg === '--verbose') verbose = true;
    else if (arg === '--help' || arg === '-h') {
      printHelp();
      return 0;
    } else throw new Error(`Unknown option: ${arg}`);
  }

  const root = findRepoRoot(process.cwd());
  const filePath = resolve(root, file);
  if (!existsSync(filePath)) {
    console.error(`[golden] MISSING ${filePath} (B05 Phase A, human-authored).`);
    return 2;
  }

  const schemaObject = schema
    ? (JSON.parse(readFileSync(join(root, 'contracts', 'schemas', 'golden-eval.schema.json'), 'utf8')) as object)
    : undefined;
  const disjointness = vs ? loadDisjointnessInput(resolve(root, vs)) : undefined;
  const runner = createRelateGraphRunner(join(root, 'data', 'pokedex.rl'));
  const result = await validateAndEnrichGoldenEntries(loadGoldenEntries(filePath), {
    solve: (ir) => solveBreederQuery(ir, runner),
    minCases: min,
    requireCoverage: coverage,
    verbose,
    ...(schemaObject ? { schema: schemaObject } : {}),
    ...(disjointness ? { disjointness } : {}),
    checkDerived: check,
  });

  for (const warning of result.warnings) console.warn(`[golden] WARN ${warning}`);
  for (const error of result.errors) console.error(`[golden] ERROR ${error}`);
  console.log(
    `[golden] ${result.ok ? 'OK' : 'FAILED'} cases=${result.stats.total} categories=${JSON.stringify(
      result.stats.byCategory
    )} intents=${JSON.stringify(result.stats.byIntent)} hops=${JSON.stringify(
      result.stats.hopCounts
    )} pairs=${result.stats.pairKeys} holdoutTarget=${result.stats.holdoutTarget}${
      result.stats.holdoutUnseenRatio === null ? '' : ` holdoutUnseen=${result.stats.holdoutUnseenRatio}`
    } abstain=${JSON.stringify(result.stats.abstainReasons)}`
  );

  if (write) {
    if (!result.ok) {
      console.error('[golden] Not writing: validation failed.');
      return 1;
    }
    writeFileSync(filePath, `${result.enriched.map((entry) => JSON.stringify(entry)).join('\n')}\n`, 'utf8');
    console.log(`[golden] Wrote ${result.enriched.length} enriched cases -> ${filePath}`);
  }
  return result.ok ? 0 : 1;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('[golden] FATAL:', err);
      process.exit(1);
    });
}
