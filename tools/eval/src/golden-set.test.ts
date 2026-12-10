import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { SolveResponse } from '@pokebreeder/core';
import { solveBreederQuery } from '@pokebreeder/core';
import { createRelateGraphRunner } from '@pokebreeder/relate-node';
import {
  GOLDEN_CATEGORIES,
  GOLDEN_CATEGORY_QUOTAS,
  GOLDEN_INTENTS,
  GOLDEN_TOTAL_TARGET,
  loadGoldenEntries,
  validateAndEnrichGoldenEntries,
  type GoldenRawEntry,
  type GoldenValidationResult,
} from './golden-set';

const fakeSolve = async (): Promise<SolveResponse> =>
  ({
    intent: 'evolution_path',
    status: 'ok',
    total_solutions: 2,
    solutions: [{ kind: 'evolution_path', path: [{ slug: 'bisharp' }, { slug: 'kingambit' }] }],
    brainPayload: {},
  }) as unknown as SolveResponse;

function base(overrides: Partial<GoldenRawEntry>): GoldenRawEntry {
  return {
    id: 'gold_001',
    category: 'direct',
    expected_intent: 'evolution_path',
    user_query: 'How does Bisharp evolve into Kingambit?',
    gold_dsl: 'intent: evolution_path\nfrom: Bisharp\nto: Kingambit',
    ...overrides,
  };
}

describe('B05 Phase A · golden-set validator', () => {
  it('enriches a case with deterministic IR, status, totals and top-1 signature', async () => {
    const res = await validateAndEnrichGoldenEntries([base({})], {
      solve: fakeSolve,
      minCases: 0,
      requireCoverage: false,
    });
    expect(res.ok).toBe(true);
    expect(res.enriched[0]?.expected_status).toBe('ok');
    expect(res.enriched[0]?.expected_total_solutions).toBe(2);
    expect(res.enriched[0]?.expected_top1_signature).toBe('ep:bisharp>kingambit');
    expect(res.enriched[0]?.gold_ir.intent).toBe('evolution_path');
  });

  it('flags duplicate ids, invalid enums, and intent mismatch', async () => {
    const res = await validateAndEnrichGoldenEntries(
      [
        base({ id: 'gold_001' }),
        base({ id: 'gold_001', category: 'nope' }),
        base({ id: 'bad', expected_intent: 'breeding_plan' }),
      ],
      { solve: fakeSolve, minCases: 0, requireCoverage: false }
    );
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('duplicate id'))).toBe(true);
    expect(res.errors.some((e) => e.includes('invalid category'))).toBe(true);
    expect(res.errors.some((e) => e.includes('id must match'))).toBe(true);
    expect(res.errors.some((e) => e.includes('!= expected_intent'))).toBe(true);
  });

  it('marks abstain cases without solving and keeps totals/signature empty', async () => {
    let solved = 0;
    const res = await validateAndEnrichGoldenEntries(
      [
        base({
          id: 'gold_010',
          category: 'out_of_scope_abstain',
          expected_intent: 'abstain',
          user_query: 'What EV spread should Dragonite run in VGC?',
          gold_dsl: 'intent: abstain\nreason: battle_stats',
        }),
      ],
      {
        solve: async (ir) => {
          solved++;
          return fakeSolve();
        },
        minCases: 0,
        requireCoverage: false,
      }
    );
    expect(res.ok).toBe(true);
    expect(solved).toBe(0);
    expect(res.enriched[0]?.expected_status).toBe('abstain');
    expect(res.enriched[0]?.expected_total_solutions).toBe(0);
    expect(res.enriched[0]?.expected_top1_signature).toBeNull();
  });

  it('rejects near-duplicate user queries inside the golden set', async () => {
    const res = await validateAndEnrichGoldenEntries(
      [
        base({ id: 'gold_001', user_query: 'How does Bisharp evolve into Kingambit?' }),
        base({ id: 'gold_002', user_query: 'How does Bisharp evolve into Kingambit please?' }),
      ],
      { solve: fakeSolve, minCases: 0, requireCoverage: false }
    );
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('near-duplicate'))).toBe(true);
  });

  it('validates enriched records against a supplied JSON Schema', async () => {
    const res = await validateAndEnrichGoldenEntries([base({})], {
      solve: fakeSolve,
      minCases: 0,
      requireCoverage: false,
      schema: { type: 'object', required: ['id', 'missing_field'] },
    });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('schema') && e.includes('missing_field'))).toBe(true);
  });

  it('fails impossible_empty cases whose solver result is not empty', async () => {
    const res = await validateAndEnrichGoldenEntries(
      [base({ category: 'impossible_empty' })],
      { solve: fakeSolve, minCases: 0, requireCoverage: false }
    );
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('impossible_empty requires solver status "empty"'))).toBe(true);
  });

  it('enforces the exact category quotas when coverage is required', async () => {
    const res = await validateAndEnrichGoldenEntries([base({})], {
      solve: fakeSolve,
      minCases: 0,
    });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('Category "direct": 1 cases, expected exactly 40'))).toBe(true);
    expect(res.errors.some((e) => e.includes('Category "multi_hop_hard": 0 cases, expected exactly 25'))).toBe(true);
  });

  it('detects stale derived fields in --check mode', async () => {
    const first = await validateAndEnrichGoldenEntries([base({})], {
      solve: fakeSolve,
      minCases: 0,
      requireCoverage: false,
    });
    const enriched = first.enriched[0]!;

    const clean = await validateAndEnrichGoldenEntries([enriched], {
      solve: fakeSolve,
      minCases: 0,
      requireCoverage: false,
      checkDerived: true,
    });
    expect(clean.errors.filter((e) => e.includes('derived field'))).toEqual([]);

    const stale = await validateAndEnrichGoldenEntries(
      [{ ...enriched, expected_top1_signature: 'ep:wrong>path' }],
      { solve: fakeSolve, minCases: 0, requireCoverage: false, checkDerived: true }
    );
    expect(stale.ok).toBe(false);
    expect(stale.errors.some((e) => e.includes('derived field "expected_top1_signature" is stale'))).toBe(true);
  });

  it('flags exact, near-duplicate and pair-holdout overlap with a synthetic split', async () => {
    const res = await validateAndEnrichGoldenEntries(
      [base({ id: 'gold_001', user_query: 'How does Bisharp evolve into Kingambit?' })],
      {
        solve: fakeSolve,
        minCases: 0,
        requireCoverage: false,
        disjointness: {
          queries: ['How does Bisharp evolve into Kingambit please?'],
          pairKeys: new Set<string>(['ep:bisharp:kingambit']),
        },
      }
    );
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('near-duplicate user_query overlap'))).toBe(true);
    expect(res.errors.some((e) => e.includes('unseen entity-pair holdout ratio'))).toBe(true);
  });
});

describe('B05 Phase A · real contracts/golden-eval.jsonl integration', () => {
  // Repo root lives three levels up from tools/eval/src/golden-set.test.ts.
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  // The committed file is the deliverable under test: the same validation the
  // `golden:check --check` CLI performs (schema, coverage matrix, count,
  // derived-field drift), driven here with the real solver so drift on the
  // 250-case file can never land silently under `npm test`.
  const GOLDEN_FILE = join(ROOT, 'contracts', 'golden-eval.jsonl');
  const SCHEMA_FILE = join(ROOT, 'contracts', 'schemas', 'golden-eval.schema.json');
  const RELATE_DB = join(ROOT, 'data', 'pokedex.rl');

  let entries: GoldenRawEntry[];
  let result: GoldenValidationResult;

  beforeAll(async () => {
    entries = loadGoldenEntries(GOLDEN_FILE);
    const schemaObject = JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')) as object;
    const runner = createRelateGraphRunner(RELATE_DB);
    result = await validateAndEnrichGoldenEntries(entries, {
      solve: (ir) => solveBreederQuery(ir, runner),
      schema: schemaObject,
      checkDerived: true,
    });
    // Mirrored by negative cases below; asserted explicitly so a silent
    // early-return can never make the suite vacuously green.
    expect(entries).toHaveLength(GOLDEN_TOTAL_TARGET);
  }, 300_000);

  it('loads exactly the committed 250-case golden set', () => {
    expect(entries).toHaveLength(GOLDEN_TOTAL_TARGET);
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(GOLDEN_TOTAL_TARGET);
  });

  it('validates, solves and covers the real file end to end (ok === true)', () => {
    // Coverage matrix (7 categories / 4 intents / feature minimums), schema
    // validation and derived-field drift are all enforced inside the
    // validator; ok === true is the combined gate the DoD requires.
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.stats.total).toBe(GOLDEN_TOTAL_TARGET);
  });

  it('meets the exact category quotas and covers all four intents', () => {
    for (const category of GOLDEN_CATEGORIES) {
      expect(result.stats.byCategory[category]).toBe(GOLDEN_CATEGORY_QUOTAS[category]);
    }
    for (const intent of GOLDEN_INTENTS) {
      expect(result.stats.byIntent[intent]).toBeGreaterThan(0);
    }
  });

  it('enriches every case with honest solver-derived fields', () => {
    for (const entry of result.enriched) {
      expect(['ok', 'empty', 'abstain']).toContain(entry.expected_status);
      if (entry.gold_ir.intent === 'abstain') {
        expect(entry.expected_top1_signature).toBeNull();
        expect(entry.expected_total_solutions).toBe(0);
      } else if (entry.expected_status === 'ok') {
        expect(entry.expected_top1_signature).not.toBeNull();
        expect(entry.expected_total_solutions).toBeGreaterThan(0);
      } else {
        expect(entry.expected_total_solutions).toBe(0);
      }
    }
  });

  it('fails when a committed derived field goes stale', () => {
    // Red/green proof for the drift guard: mutate one derived field on an
    // in-memory copy of the real entries (never the committed file) and
    // expect the same checkDerived pass to reject it.
    const sigIndex = entries.findIndex((entry) => entry.expected_top1_signature !== null);
    expect(sigIndex).toBeGreaterThanOrEqual(0);
    const drifted = entries.map((entry, index) =>
      index === sigIndex ? { ...entry, expected_top1_signature: 'ep:stale>drift' } : entry
    );
    const schemaObject = JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')) as object;
    const runner = createRelateGraphRunner(RELATE_DB);
    return validateAndEnrichGoldenEntries(drifted, {
      solve: (ir) => solveBreederQuery(ir, runner),
      schema: schemaObject,
      checkDerived: true,
    }).then((stale) => {
      expect(stale.ok).toBe(false);
      expect(stale.errors.some((e) => e.includes('derived field "expected_top1_signature" is stale'))).toBe(true);
    });
  }, 300_000);
});
