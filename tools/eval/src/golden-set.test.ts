import { describe, expect, it } from 'vitest';
import type { SolveResponse } from '@pokebreeder/core';
import { validateAndEnrichGoldenEntries, type GoldenRawEntry } from './golden-set';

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
