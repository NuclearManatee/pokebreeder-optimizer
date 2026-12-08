import type { BreederQueryIR } from '@pokebreeder/core';
import type { GoldenEvalEntry } from '../contracts-loader.ts';
import type { SynthCategory } from '../types.ts';

/**
 * Normalizes a natural-language query for exact deduplication and golden-eval disjointness.
 */
export function normalizeQueryKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Computes character/word n-grams for Jaccard near-duplicate filtering.
 */
export function buildNgrams(text: string, gramSize: number = 4): Set<string> {
  const norm = normalizeQueryKey(text);
  const grams = new Set<string>();
  if (norm.length <= gramSize) {
    if (norm.length > 0) grams.add(norm);
    return grams;
  }
  for (let i = 0; i <= norm.length - gramSize; i++) {
    grams.add(norm.slice(i, i + gramSize));
  }
  for (const w of norm.split(' ')) {
    if (w.length >= 3) grams.add(`w:${w}`);
  }
  return grams;
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of smaller) {
    if (larger.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Extracts a canonical entity-pair key from a BreederQueryIR for unseen-pair holdout tracking.
 */
export function extractEntityPairKey(ir: BreederQueryIR): string | null {
  if (ir.intent === 'breeding_plan') {
    if (ir.entities.targetPokemon && ir.entities.partnerPokemon) {
      const [a, b] = [ir.entities.targetPokemon, ir.entities.partnerPokemon].sort();
      return `partner:${a}:${b}`;
    }
    if (ir.entities.targetPokemon && ir.entities.move) {
      return `bp:${ir.entities.targetPokemon}:${ir.entities.move}`;
    }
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

/**
 * Computes canonical split_group_key for cross-task 95/5 split isolation.
 */
export function computeSplitGroupKey(ir: BreederQueryIR, fallbackId: string): string {
  if (ir.intent === 'abstain') {
    return `abstain::${ir.abstainReason ?? 'off_topic'}::${fallbackId}`;
  }
  if (ir.intent === 'egg_bridge') {
    const [a, b] = [ir.entities.groupA ?? 'unknown', ir.entities.groupB ?? 'unknown'].sort();
    return `egg_bridge::${a}::${b}`;
  }
  if (ir.intent === 'evolution_path') {
    return `evolution_path::${ir.entities.fromPokemon ?? '*'}::${ir.entities.toPokemon ?? '*'}`;
  }
  // breeding_plan
  if (ir.entities.targetPokemon && ir.entities.partnerPokemon) {
    const [a, b] = [ir.entities.targetPokemon, ir.entities.partnerPokemon].sort();
    return `partner::${a}::${b}`;
  }
  if (ir.entities.hatchBooster) {
    return `hatch_booster::${ir.constraints.forbidTrade ? 'nt' : 't'}::${ir.constraints.forbidEvoItems ? 'ni' : 'i'}`;
  }
  if (ir.entities.targetPokemon) {
    return `breeding_plan::${ir.entities.targetPokemon}::${ir.entities.move ?? ir.entities.ability?.kind ?? ir.entities.nature ?? 'plan'}`;
  }
  return `nature_lookup::${ir.entities.nature ?? `${ir.entities.natureUp ?? ''}:${ir.entities.natureDown ?? ''}`}`;
}

export interface DedupOptions {
  similarityThreshold?: number;
  goldenEval?: GoldenEvalEntry[] | null;
}

export class QueryDeduplicator {
  private readonly exactSeen = new Set<string>();
  private readonly categoryGrams = new Map<SynthCategory, Set<string>[]>();
  private readonly goldenExact = new Set<string>();
  private readonly goldenGrams: Set<string>[] = [];
  private readonly threshold: number;

  constructor(options: DedupOptions = {}) {
    this.threshold = options.similarityThreshold ?? 0.68;
    for (const entry of options.goldenEval ?? []) {
      const norm = normalizeQueryKey(entry.user_query);
      if (norm) {
        this.goldenExact.add(norm);
        this.goldenGrams.push(buildNgrams(norm));
      }
    }
  }

  /**
   * Returns `{ ok: true }` and records the query if it is neither an exact/near-duplicate
   * nor overlapping with `contracts/golden-eval.jsonl`.
   */
  checkAndAdd(category: SynthCategory, userQuery: string): { ok: true } | { ok: false; reason: string } {
    const norm = normalizeQueryKey(userQuery);
    if (!norm || norm.length < 5) {
      return { ok: false, reason: 'too_short' };
    }
    if (this.goldenExact.has(norm)) {
      return { ok: false, reason: 'golden_eval_exact_overlap' };
    }
    if (this.exactSeen.has(norm)) {
      return { ok: false, reason: 'exact_duplicate' };
    }

    const goldenCheckGrams = buildNgrams(norm, 4);
    for (const gGrams of this.goldenGrams) {
      if (jaccardSimilarity(goldenCheckGrams, gGrams) >= this.threshold) {
        return { ok: false, reason: 'golden_eval_near_overlap' };
      }
    }

    const gramSize = category === 'out_of_scope_abstain' ? 3 : 4;
    const catThreshold =
      category === 'out_of_scope_abstain' ? Math.min(this.threshold, 0.55) : this.threshold;
    const grams = gramSize === 4 ? goldenCheckGrams : buildNgrams(norm, gramSize);

    const catList = this.categoryGrams.get(category) ?? [];
    for (const existing of catList) {
      if (jaccardSimilarity(grams, existing) >= catThreshold) {
        return { ok: false, reason: 'near_duplicate' };
      }
    }

    this.exactSeen.add(norm);
    catList.push(grams);
    this.categoryGrams.set(category, catList);
    return { ok: true };
  }
}
