import { describe, expect, it } from 'vitest';
import type { GraphEdgeVM, GraphNodeVM, GraphPathVM, GraphScene } from '@pokebreeder/core';

import { buildMemoryOverview, type MemoryOverview, type OverviewMembershipRow, type OverviewPairRow } from '../engine/memory-overview';
import {
  DRILLDOWN_MAX_ELEMENTS,
  NO_EGG_GROUP_LINK_NOTE,
  buildGraphDrilldown,
  overviewEggGroupId,
  resultEggGroupSlug,
} from './graph-drilldown';

const GROUPS = [
  { slug: 'monster', name: 'Monster' },
  { slug: 'water1', name: 'Water 1' },
  { slug: 'field', name: 'Field' },
];

function overviewWith(memberships: OverviewMembershipRow[], pairs: OverviewPairRow[] = []): MemoryOverview {
  return buildMemoryOverview(GROUPS, pairs, memberships);
}

function bridgeScene(): GraphScene {
  const nodes: GraphNodeVM[] = [
    { id: 'eg:monster', kind: 'egg_group', label: 'Monster', role: 'context', capabilities: ['inspect'] },
    { id: 'eg:water1', kind: 'egg_group', label: 'Water 1', role: 'context', capabilities: ['inspect'] },
    {
      id: 'poke:bridge',
      kind: 'pokemon',
      label: 'Bridge',
      role: 'bridge',
      capabilities: ['inspect', 'set-as-target', 'exclude-pokemon'],
      meta: { baseStageSlug: 'bridge-base', pokemonSlug: 'bridge' },
    },
    {
      id: 'nat:adamant',
      kind: 'nature',
      label: 'Adamant',
      role: 'target',
      capabilities: ['inspect'],
    },
  ];
  const edges: GraphEdgeVM[] = [
    { id: 'eg:monster->poke:bridge:Egg Group A', source: 'eg:monster', target: 'poke:bridge', label: 'Egg Group A', role: 'active_path' },
    { id: 'poke:bridge->eg:water1:Egg Group B', source: 'poke:bridge', target: 'eg:water1', label: 'Egg Group B', role: 'active_path' },
  ];
  const paths: GraphPathVM[] = [
    {
      id: 'path-1',
      rank: 1,
      title: 'Bridge',
      nodeIds: ['eg:monster', 'poke:bridge', 'eg:water1'],
      edgeIds: edges.map((edge) => edge.id),
    },
    { id: 'path-2', rank: 2, title: 'Adamant', nodeIds: ['nat:adamant'], edgeIds: [] },
  ];
  return { nodes, edges, paths, activePathId: 'path-1' };
}

const BRIDGE_MEMBERSHIPS: OverviewMembershipRow[] = [
  { family: 'bridge-base', slug: 'monster' },
  { family: 'bridge-base', slug: 'water1' },
];

describe('graph-drilldown · Egg Group slug mapping', () => {
  it('maps result eg:<slug> ids onto overview egg-group:<slug> ids and rejects other ids', () => {
    expect(resultEggGroupSlug('eg:monster')).toBe('monster');
    expect(overviewEggGroupId('monster')).toBe('egg-group:monster');
    expect(resultEggGroupSlug('poke:bridge')).toBeNull();
  });
});

describe('graph-drilldown · merge', () => {
  it('reuses overview Egg Group nodes, remaps result endpoints and path ids, and keeps the active path', () => {
    const overview = overviewWith(BRIDGE_MEMBERSHIPS, [{ a: 'monster', b: 'water1', families: 1 }]);
    const drill = buildGraphDrilldown(overview, bridgeScene(), 'path-1');
    expect(drill).not.toBeNull();
    const scene = drill!.scene;

    const nodeIds = scene.nodes.map((node) => node.id);
    expect(new Set(nodeIds).size).toBe(nodeIds.length);
    expect(nodeIds).toContain('egg-group:monster');
    expect(nodeIds).not.toContain('eg:monster');

    const route = scene.paths.find((path) => path.id === 'path-1');
    expect(route?.nodeIds).toEqual(['egg-group:monster', 'poke:bridge', 'egg-group:water1']);
    expect(scene.activePathId).toBe('path-1');
    for (const edgeId of route!.edgeIds) {
      expect(scene.edges.some((edge) => edge.id === edgeId)).toBe(true);
    }
    const routeEdge = scene.edges.find((edge) => edge.id === 'egg-group:monster->poke:bridge:Egg Group A');
    expect(routeEdge).toMatchObject({ source: 'egg-group:monster', target: 'poke:bridge', role: 'active_path' });
  });

  it('draws differentiated association connectors from Pokémon to their overview groups only', () => {
    const overview = overviewWith(BRIDGE_MEMBERSHIPS);
    const drill = buildGraphDrilldown(overview, bridgeScene(), 'path-1')!;

    const associations = drill.scene.edges.filter((edge) => edge.id.startsWith('assoc:'));
    expect(associations.map((edge) => [edge.source, edge.target]).sort()).toEqual([
      ['poke:bridge', 'egg-group:monster'],
      ['poke:bridge', 'egg-group:water1'],
    ]);
    expect(associations.every((edge) => edge.label === 'member of' && edge.role === 'context')).toBe(true);
    expect(drill.focus.associationEdgeIds.sort()).toEqual(associations.map((edge) => edge.id).sort());
    expect(drill.focus.nodeIds).toEqual(expect.arrayContaining(['poke:bridge', 'egg-group:monster', 'egg-group:water1']));
  });

  it('exposes the active route nodes as the fit target, a subset of the focused nodes', () => {
    const overview = overviewWith(BRIDGE_MEMBERSHIPS);
    const scene = bridgeScene();
    const drill = buildGraphDrilldown(overview, scene, 'path-1')!;

    expect([...drill.focus.pathNodeIds].sort()).toEqual(['egg-group:monster', 'egg-group:water1', 'poke:bridge']);
    expect(scene.paths.find((path) => path.id === 'path-1')!.nodeIds).toHaveLength(3);
    expect(drill.focus.nodeIds).toEqual(expect.arrayContaining(drill.focus.pathNodeIds));
  });

  it('keeps a nature node as a detail node with no invented group link, and notes it', () => {
    const overview = overviewWith(BRIDGE_MEMBERSHIPS);
    const drill = buildGraphDrilldown(overview, bridgeScene(), 'path-1')!;
    const nature = drill.scene.nodes.find((node) => node.id === 'nat:adamant');
    expect(nature?.subtitle).toBe(NO_EGG_GROUP_LINK_NOTE);
    expect(drill.scene.edges.some((edge) => edge.source === 'nat:adamant' || edge.target === 'nat:adamant')).toBe(false);
    expect(drill.focus.nodeIds).not.toContain('nat:adamant');
  });

  it('notes an unmapped Pokémon family and draws no association for it', () => {
    const scene = bridgeScene();
    const bridge = scene.nodes.find((node) => node.id === 'poke:bridge')!;
    bridge.meta = { baseStageSlug: 'orphan-base', pokemonSlug: 'bridge' };
    const drill = buildGraphDrilldown(overviewWith(BRIDGE_MEMBERSHIPS), scene, 'path-1')!;

    const node = drill.scene.nodes.find((vm) => vm.id === 'poke:bridge');
    expect(node?.subtitle).toBe(NO_EGG_GROUP_LINK_NOTE);
    expect(drill.scene.edges.some((edge) => edge.id.startsWith('assoc:'))).toBe(false);
  });

  it('returns null when there is no active path to focus', () => {
    expect(buildGraphDrilldown(overviewWith([]), bridgeScene(), null)).toBeNull();
    expect(buildGraphDrilldown(overviewWith([]), bridgeScene(), 'missing')).toBeNull();
  });

  it('never mutates its inputs', () => {
    const overview = overviewWith(BRIDGE_MEMBERSHIPS);
    const scene = bridgeScene();
    const before = JSON.stringify(scene);
    buildGraphDrilldown(overview, scene, 'path-1');
    expect(JSON.stringify(scene)).toBe(before);
  });
});

function manyAlternatives(count: number): GraphScene {
  const nodes: GraphNodeVM[] = [];
  const edges: GraphEdgeVM[] = [];
  const paths: GraphPathVM[] = [];
  for (let index = 0; index < count; index += 1) {
    const ids = [`poke:a${index}`, `poke:b${index}`, `poke:c${index}`];
    for (const id of ids) {
      nodes.push({
        id,
        kind: 'pokemon',
        label: id,
        role: 'intermediate',
        capabilities: ['inspect'],
        meta: { baseStageSlug: 'bridge-base', pokemonSlug: id.slice(5) },
      });
    }
    const pathEdges = [
      { id: `${ids[0]}->${ids[1]}:Breed`, source: ids[0]!, target: ids[1]!, label: 'Breed', role: 'alternative_path' as const },
      { id: `${ids[1]}->${ids[2]}:Breed`, source: ids[1]!, target: ids[2]!, label: 'Breed', role: 'alternative_path' as const },
    ];
    edges.push(...pathEdges);
    paths.push({
      id: `path-${index + 1}`,
      rank: index + 1,
      title: `Route ${index + 1}`,
      nodeIds: ids,
      edgeIds: pathEdges.map((edge) => edge.id),
    });
  }
  return { nodes, edges, paths, activePathId: 'path-1' };
}

describe('graph-drilldown · deterministic 120-element cap', () => {
  it('keeps the whole active path and drops whole alternatives before it, never exceeding the cap', () => {
    const overview = overviewWith(BRIDGE_MEMBERSHIPS, [{ a: 'monster', b: 'water1', families: 1 }]);
    const drill = buildGraphDrilldown(overview, manyAlternatives(80), 'path-1')!;

    expect(drill.elementCount).toBeLessThanOrEqual(DRILLDOWN_MAX_ELEMENTS);
    expect(drill.scene.nodes.length + drill.scene.edges.length).toBe(drill.elementCount);
    expect(drill.omittedAlternatives).toBeGreaterThan(0);
    expect(drill.scene.paths.map((path) => path.id)).toContain('path-1');
    expect(drill.scene.paths.find((path) => path.id === 'path-1')?.nodeIds).toEqual(['poke:a0', 'poke:b0', 'poke:c0']);
    // Included alternatives are whole routes, in rank order.
    const kept = drill.scene.paths.map((path) => path.id);
    expect(kept).toEqual([...kept].sort((a, b) => Number(a.slice(5)) - Number(b.slice(5))));
    for (const path of drill.scene.paths) {
      for (const edgeId of path.edgeIds) expect(drill.scene.edges.some((edge) => edge.id === edgeId)).toBe(true);
    }
  });

  it('is deterministic for the same input', () => {
    const overview = overviewWith(BRIDGE_MEMBERSHIPS);
    const first = buildGraphDrilldown(overview, manyAlternatives(80), 'path-1');
    const second = buildGraphDrilldown(overview, manyAlternatives(80), 'path-1');
    expect(second).toEqual(first);
  });

  it('says overview context links were condensed when the cap cannot fit them all', () => {
    const groups = Array.from({ length: 15 }, (_, index) => ({ slug: `g${String(index).padStart(2, '0')}`, name: `G${index}` }));
    const pairs: OverviewPairRow[] = [];
    for (const a of groups) for (const b of groups) if (a.slug !== b.slug) pairs.push({ a: a.slug, b: b.slug, families: 1 });
    const overview = buildMemoryOverview(groups, pairs, [{ family: 'bridge-base', slug: 'g00' }]);

    const drill = buildGraphDrilldown(overview, manyAlternatives(40), 'path-1')!;
    expect(drill.elementCount).toBeLessThanOrEqual(DRILLDOWN_MAX_ELEMENTS);
    expect(drill.contextCondensed).toBe(true);
    expect(drill.scene.nodes.filter((node) => node.kind === 'egg_group')).toHaveLength(15);
  });

  it('reports no condensing when everything fits', () => {
    const drill = buildGraphDrilldown(overviewWith(BRIDGE_MEMBERSHIPS, [{ a: 'monster', b: 'water1', families: 1 }]), bridgeScene(), 'path-1')!;
    expect(drill.contextCondensed).toBe(false);
    expect(drill.omittedAlternatives).toBe(0);
  });
});
