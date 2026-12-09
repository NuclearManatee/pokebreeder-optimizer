#!/usr/bin/env node
/**
 * B05 Phase A · Golden Eval Set authoring & validation helper.
 *
 * The human authors `user_query` + `gold_dsl` (+ category/intent/settings);
 * this helper deterministically fills `gold_ir`, `expected_status`,
 * `expected_total_solutions` and `expected_top1_signature` from
 * `packages/core` on `data/pokedex.rl`, and checks coverage/disjointness.
 *
 * Usage:
 *   npm run golden:validate -w tools/eval                  # validate + report
 *   npm run golden:validate -w tools/eval -- --write       # enrich in place (only if ok)
 *   npm run golden:validate -w tools/eval -- --file path --min 0
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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

export interface GoldenValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  enriched: GoldenEnrichedEntry[];
  stats: {
    total: number;
    byCategory: Record<string, number>;
    byIntent: Record<string, number>;
    pairKeys: number;
    holdoutTarget: number;
  };
}

export interface GoldenValidationOptions {
  solve?: (ir: BreederQueryIR) => Promise<SolveResponse>;
  minCases?: number;
  requireCoverage?: boolean;
  verbose?: boolean;
}

const ID_RE = /^gold_[0-9]{3,}$/;

function normalizeQueryKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildNgrams(text: string, gramSize = 4): Set<string> {
  const norm = normalizeQueryKey(text);
  const grams = new Set<string>();
  if (norm.length <= gramSize) {
    if (norm.length > 0) grams.add(norm);
    return grams;
  }
  for (let i = 0; i <= norm.length - gramSize; i++) grams.add(norm.slice(i, i + gramSize));
  return grams;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of small) if (large.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function pairKey(ir: BreederQueryIR): string | null {
  if (ir.intent === 'breeding_plan') {
    if (ir.entities.targetPokemon && ir.entities.partnerPokemon) {
      const [a, b] = [ir.entities.targetPokemon, ir.entities.partnerPokemon].sort();
      return `partner:${a}:${b}`;
    }
    if (ir.entities.targetPokemon && ir.entities.move) return `bp:${ir.entities.targetPokemon}:${ir.entities.move}`;
    return null;
  }
  if (ir.intent === 'evolution_path' && ir.entities.fromPokemon && ir.entities.toPokemon) {
    return `ep:${ir.entities.fromPokemon}:${ir.entities.toPokemon}`;
  }
  if (ir.intent === 'egg_bridge' && ir.entities.groupA && ir.entities.groupB) {
    const [a, b] = [ir.entities.groupA, ir.entities.groupB].sort();
    return `eb:${a}:${b}`;
  }
  return null;
}

function findRepoRoot(start: string): string {
  let cur = resolve(start);
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(cur, 'contracts', 'prompts.json')) && existsSync(join(cur, 'data', 'pokedex.rl'))) {
      return cur;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  throw new Error(`Cannot locate repository root from ${start}`);
}

export function loadGoldenEntries(filePath: string): GoldenRawEntry[] {
  return readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      try {
        return JSON.parse(l) as GoldenRawEntry;
      } catch (err) {
        throw new Error(`${filePath}:${i + 1}: invalid JSON: ${String(err)}`);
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
  const minCases = options.minCases ?? 200;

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
    if (!entry.user_query || entry.user_query.trim().length < 3) {
      errors.push(`${label}: user_query too short`);
    }
    if (!entry.gold_dsl || entry.gold_dsl.trim().length < 10) {
      errors.push(`${label}: gold_dsl too short`);
    }
    if (!Array.isArray(entry.must_cite_notes ?? [])) {
      errors.push(`${label}: must_cite_notes must be an array`);
    }

    const settings = { ...DEFAULT_SETTINGS, ...(entry.session_settings ?? {}) };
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

    let expected_status: 'ok' | 'empty' | 'abstain';
    let expected_total = 0;
    let signature: string | null = null;

    if (ir.intent === 'abstain') {
      expected_status = 'abstain';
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
      expected_status = solve.status === 'ok' ? 'ok' : 'empty';
      expected_total = solve.total_solutions;
      signature = computeTop1Signature(solve);
      if (entry.category === 'impossible_empty' && solve.status !== 'empty') {
        warnings.push(`${label}: category impossible_empty but solver status is "${solve.status}"`);
      }
    }

    byCategory[entry.category] = (byCategory[entry.category] ?? 0) + 1;
    byIntent[ir.intent] = (byIntent[ir.intent] ?? 0) + 1;
    const pk = pairKey(ir);
    if (pk) pairs.add(pk);

    const grams = buildNgrams(entry.user_query);
    for (const prev of queries) {
      if (jaccard(grams, prev.grams) >= 0.68) {
        errors.push(`${label}: near-duplicate user_query with ${prev.id}`);
        break;
      }
    }
    queries.push({ id: entry.id, grams });

    enriched.push({
      ...entry,
      session_settings: settings,
      gold_ir: JSON.parse(JSON.stringify(ir)) as BreederQueryIR,
      expected_status,
      expected_total_solutions: expected_total,
      expected_top1_signature: signature,
      must_cite_notes: entry.must_cite_notes ?? [],
    });
  }

  if (raw.length < minCases) {
    errors.push(`Golden set has ${raw.length} cases; minimum is ${minCases} (target 250).`);
  }
  if (options.requireCoverage !== false) {
    for (const c of GOLDEN_CATEGORIES) {
      if (!byCategory[c]) errors.push(`Golden set is missing category "${c}".`);
    }
    for (const i of GOLDEN_INTENTS) {
      if (!byIntent[i]) errors.push(`Golden set is missing intent "${i}".`);
    }
  }
  if (pairs.size < 10) {
    warnings.push(
      `Only ${pairs.size} distinct entity pairs: the ~35% unseen-pair holdout is fragile below ~10 pairs.`
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    enriched,
    stats: {
      total: enriched.length,
      byCategory,
      byIntent,
      pairKeys: pairs.size,
      holdoutTarget: Math.ceil(pairs.size * 0.4),
    },
  };
}

function printHelp(): void {
  console.log(`Golden Eval authoring helper
  --file <path>   Golden JSONL (default contracts/golden-eval.jsonl)
  --write         Enrich + rewrite the file in place when validation passes
  --min <n>       Minimum case count (default 200)
  --no-coverage   Skip 7-category / 4-intent coverage requirement
  --verbose       Log each case before solving (useful to locate a failing case)
  -h, --help      Show help`);
}

async function main(argv: string[]): Promise<number> {
  let file = 'contracts/golden-eval.jsonl';
  let write = false;
  let min = 200;
  let coverage = true;
  let verbose = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--file') file = argv[++i] ?? file;
    else if (a === '--write') write = true;
    else if (a === '--min') min = Number(argv[++i] ?? min);
    else if (a === '--no-coverage') coverage = false;
    else if (a === '--verbose') verbose = true;
    else if (a === '--help' || a === '-h') {
      printHelp();
      return 0;
    } else throw new Error(`Unknown option: ${a}`);
  }

  const root = findRepoRoot(process.cwd());
  const filePath = resolve(root, file);
  if (!existsSync(filePath)) {
    console.error(`[golden] MISSING ${filePath} (B05 Phase A, human-authored).`);
    return 2;
  }

  const runner = createRelateGraphRunner(join(root, 'data', 'pokedex.rl'));
  const result = await validateAndEnrichGoldenEntries(loadGoldenEntries(filePath), {
    solve: (ir) => solveBreederQuery(ir, runner),
    minCases: min,
    requireCoverage: coverage,
    verbose,
  });

  for (const w of result.warnings) console.warn(`[golden] WARN ${w}`);
  for (const e of result.errors) console.error(`[golden] ERROR ${e}`);
  console.log(
    `[golden] ${result.ok ? 'OK' : 'FAILED'} cases=${result.stats.total} categories=${JSON.stringify(result.stats.byCategory)} intents=${JSON.stringify(result.stats.byIntent)} pairs=${result.stats.pairKeys} holdoutTarget=${result.stats.holdoutTarget}`
  );

  if (write) {
    if (!result.ok) {
      console.error('[golden] Not writing: validation failed.');
      return 1;
    }
    writeFileSync(filePath, `${result.enriched.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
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
