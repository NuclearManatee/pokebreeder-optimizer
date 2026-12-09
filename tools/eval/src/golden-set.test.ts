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
});
