import { describe, expect, it } from 'vitest';
import { QueryDeduplicator } from './dedup.ts';

describe('QueryDeduplicator · cross-category and golden-eval thresholds', () => {
  it('rejects exact and near duplicates across categories, not only within one', () => {
    const d = new QueryDeduplicator();
    expect(d.checkAndAdd('direct', 'How do I breed Dragon Dance onto Squirtle?').ok).toBe(true);

    const exact = d.checkAndAdd('multi_constraint', 'how do i breed dragon dance onto squirtle');
    expect(exact.ok).toBe(false);

    const crossNear = d.checkAndAdd('colloquial_slang', 'How can I breed Dragon Dance onto Squirtle?');
    expect(crossNear.ok).toBe(false);
    if (!crossNear.ok) expect(crossNear.reason).toBe('cross_category_near_duplicate');
  });

  it('rejects golden-eval near overlaps at the shared 0.68 threshold', () => {
    const d = new QueryDeduplicator({
      goldenEval: [
        {
          id: 'g1',
          category: 'direct',
          expected_intent: 'breeding_plan',
          user_query: 'How do I breed Dragon Dance onto Squirtle?',
          gold_dsl: 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance',
          gold_ir: { intent: 'breeding_plan', entities: {} },
        },
      ],
    });
    const res = d.checkAndAdd('direct', 'How do I breed Dragon Dance onto Squirtle please?');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('golden_eval_near_overlap');
  });

  it('seed() re-admits an already-validated query without rejection', () => {
    const d = new QueryDeduplicator();
    d.seed('direct', 'How do I breed Dragon Dance onto Squirtle?');
    expect(d.checkAndAdd('direct', 'How do I breed Dragon Dance onto Squirtle?').ok).toBe(false);
    expect(d.checkAndAdd('direct', 'How do I breed Belly Drum onto Charmander?').ok).toBe(true);
  });
});
