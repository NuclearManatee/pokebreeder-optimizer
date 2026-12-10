import type { PokedexSeedPayload } from '@pokebreeder/core';
import { describe, expect, it } from 'vitest';

import { INDEX_STATEMENTS, assertSeedPayload, buildHydrationPlan, planRowCount } from './hydration';

function payload(): PokedexSeedPayload {
  return {
    schemaVersion: 'seed-v1',
    domainPerimeter: 'strict-gen9-scarlet-violet',
    generatedFromCommit: '7'.repeat(40),
    nodes: {
      pokemon: [
        { slug: 'pikachu', name: 'Pikachu' },
        { slug: 'bulbasaur', name: 'Bulbasaur' },
        { slug: 'charmander', name: 'Charmander' },
      ],
      eggGroups: [{ slug: 'field', name: 'Field' }],
      moves: [{ slug: 'tackle', name: 'Tackle' }],
      abilities: [{ slug: 'static', name: 'Static' }],
      natures: [{ slug: 'timid', name: 'Timid' }],
    },
    edges: {
      inEggGroup: [
        { from: 'pikachu', to: 'field' },
        { from: 'bulbasaur', to: 'field' },
      ],
      learnsMove: [{ from: 'pikachu', to: 'tackle', props: { methods: ['level-up'] } }],
      hasAbility: [{ from: 'pikachu', to: 'static', props: { slot: 1 } }],
      evolvesTo: [{ from: 'pichu', to: 'pikachu', props: { trigger: 'level-up' } }],
    },
  };
}

describe('buildHydrationPlan', () => {
  it('orders nodes (sorted by slug) → indexes → edges', () => {
    const plan = buildHydrationPlan(payload());
    const pokemon = plan[0]!;
    expect(pokemon.rows.map((r) => r.slug)).toEqual(['bulbasaur', 'charmander', 'pikachu']);

    const indexAt = plan.findIndex((s) => s.cypher === INDEX_STATEMENTS[0]);
    const firstEdgeAt = plan.findIndex((s) => s.cypher.includes('IN_EGG_GROUP'));
    expect(indexAt).toBeGreaterThan(0);
    expect(firstEdgeAt).toBeGreaterThan(indexAt);

    const edgeTypes = plan.slice(firstEdgeAt).map((s) => s.cypher.match(/\[:([A-Z_]+)/)?.[1]);
    expect(edgeTypes).toEqual(['IN_EGG_GROUP', 'LEARNS_MOVE', 'HAS_ABILITY', 'EVOLVES_TO']);
  });

  it('sorts edges by (from, to) and batches rows', () => {
    const plan = buildHydrationPlan(payload(), 1);
    const eggEdges = plan.filter((s) => s.cypher.includes('IN_EGG_GROUP'));
    expect(eggEdges.map((s) => s.rows[0]!.from)).toEqual(['bulbasaur', 'pikachu']);

    const pokemon = plan.filter((s) => s.cypher.includes('(:Pokemon {'));
    expect(pokemon).toHaveLength(3);
  });

  it('emits every index statement exactly once', () => {
    const plan = buildHydrationPlan(payload());
    for (const index of INDEX_STATEMENTS) {
      expect(plan.filter((s) => s.cypher === index)).toHaveLength(1);
    }
  });

  it('counts rows for progress', () => {
    expect(planRowCount(buildHydrationPlan(payload()))).toBe(3 + 1 + 1 + 1 + 1 + 2 + 1 + 1 + 1);
  });

  it('rejects an unknown schemaVersion', () => {
    const bad = { ...payload(), schemaVersion: 'seed-v2' };
    expect(() => assertSeedPayload(bad)).toThrowError(/schemaVersion/);
    expect(() => buildHydrationPlan(bad as unknown as PokedexSeedPayload)).toThrowError(/schemaVersion/);
  });

  it('rejects a missing domainPerimeter', () => {
    const bad = { ...payload(), domainPerimeter: undefined };
    expect(() => assertSeedPayload(bad)).toThrowError(/domainPerimeter/);
  });
});
