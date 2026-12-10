import { describe, expect, it } from 'vitest';

import {
  OVERVIEW_MAX_LINKS,
  OVERVIEW_MAX_NODES,
  buildMemoryOverview,
  overviewToScene,
  type OverviewGroupRow,
  type OverviewPairRow,
} from './memory-overview';

function groups(count: number): OverviewGroupRow[] {
  return Array.from({ length: count }, (_, index) => ({ slug: `group-${String(index).padStart(2, '0')}`, name: `Group ${index}` }));
}

describe('MEMORY overview aggregation', () => {
  it('includes every Egg Group, isolated ones too, with deterministic ids', () => {
    const overview = buildMemoryOverview(
      [
        { slug: 'water1', name: 'Water 1' },
        { slug: 'ditto', name: 'Ditto' },
        { slug: 'undiscovered', name: 'Undiscovered' },
      ],
      [{ a: 'water1', b: 'ditto', families: 2 }]
    );

    expect(overview.nodes.map((node) => node.id)).toEqual([
      'egg-group:ditto',
      'egg-group:undiscovered',
      'egg-group:water1',
    ]);
    expect(overview.links).toEqual([
      { id: 'egg-link:ditto:water1', source: 'egg-group:ditto', target: 'egg-group:water1', families: 2 },
    ]);
  });

  it('collapses reversed pairs into one link and drops self, empty and unknown pairs', () => {
    const overview = buildMemoryOverview(groups(3), [
      { a: 'group-00', b: 'group-01', families: 4 },
      { a: 'group-01', b: 'group-00', families: 4 },
      { a: 'group-02', b: 'group-02', families: 9 },
      { a: 'group-00', b: 'group-02', families: 0 },
      { a: 'group-00', b: 'missing', families: 3 },
    ]);

    expect(overview.links).toHaveLength(1);
    expect(overview.links[0]?.families).toBe(4);
  });

  it('is bounded to 15 nodes and 105 links even for oversized inputs', () => {
    const all = groups(OVERVIEW_MAX_NODES + 3);
    const pairs: OverviewPairRow[] = [];
    for (const a of all) for (const b of all) pairs.push({ a: a.slug, b: b.slug, families: 1 });

    const overview = buildMemoryOverview(all, pairs);
    expect(overview.nodes).toHaveLength(OVERVIEW_MAX_NODES);
    expect(overview.links.length).toBeLessThanOrEqual(OVERVIEW_MAX_LINKS);
    expect(overview.links.length).toBe((OVERVIEW_MAX_NODES * (OVERVIEW_MAX_NODES - 1)) / 2);
  });

  it('is independent of input order', () => {
    const pairs: OverviewPairRow[] = [
      { a: 'group-00', b: 'group-01', families: 1 },
      { a: 'group-01', b: 'group-02', families: 2 },
    ];
    const forward = buildMemoryOverview(groups(3), pairs);
    const reversed = buildMemoryOverview([...groups(3)].reverse(), [...pairs].reverse());
    expect(reversed).toEqual(forward);
  });

  it('maps each breedable family to its sorted, known Egg Group slugs without adding nodes', () => {
    const overview = buildMemoryOverview(
      [
        { slug: 'monster', name: 'Monster' },
        { slug: 'water1', name: 'Water 1' },
      ],
      [],
      [
        { family: 'charmander', slug: 'monster' },
        { family: 'charmander', slug: 'water1' },
        { family: 'charmander', slug: 'water1' },
        { family: 'squirtle', slug: 'water1' },
        { family: 'orphan', slug: 'not-an-egg-group' },
        { family: '', slug: 'monster' },
      ]
    );

    expect(overview.familyToEggGroups.get('charmander')).toEqual(['monster', 'water1']);
    expect(overview.familyToEggGroups.get('squirtle')).toEqual(['water1']);
    expect(overview.familyToEggGroups.has('orphan')).toBe(false);
    expect(overview.familyToEggGroups.has('')).toBe(false);
    expect(overview.nodes).toHaveLength(2);
    expect(overview.links).toEqual([]);
  });

  it('keeps the family lookup independent of membership row order', () => {
    const groupsInput = [
      { slug: 'monster', name: 'Monster' },
      { slug: 'water1', name: 'Water 1' },
    ];
    const rows = [
      { family: 'charmander', slug: 'water1' },
      { family: 'squirtle', slug: 'water1' },
      { family: 'charmander', slug: 'monster' },
    ];
    const forward = buildMemoryOverview(groupsInput, [], rows);
    const reversed = buildMemoryOverview(groupsInput, [], [...rows].reverse());
    expect(reversed.familyToEggGroups).toEqual(forward.familyToEggGroups);
    expect([...reversed.familyToEggGroups.keys()]).toEqual([...forward.familyToEggGroups.keys()]);
  });

  it('projects onto a context-only GraphScene with family-count labels', () => {
    const scene = overviewToScene(
      buildMemoryOverview(
        [
          { slug: 'monster', name: 'Monster' },
          { slug: 'water1', name: 'Water 1' },
        ],
        [{ a: 'monster', b: 'water1', families: 1 }]
      )
    );

    expect(scene.paths).toEqual([]);
    expect(scene.activePathId).toBeNull();
    expect(scene.nodes.every((node) => node.kind === 'egg_group' && node.role === 'context' && node.capabilities.length === 0)).toBe(true);
    expect(scene.edges[0]?.label).toBe('1 family');
  });
});
