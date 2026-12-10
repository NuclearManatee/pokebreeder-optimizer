// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { GraphEdgeVM, GraphNodeVM, GraphScene, QueryIntent } from '@pokebreeder/core';
import { layoutFocusedGraph, layoutGraph, NODE_HEIGHT, NODE_WIDTH } from './graph-layout';

function node(id: string, role: GraphNodeVM['role'], kind: GraphNodeVM['kind'] = 'pokemon'): GraphNodeVM {
  return { id, kind, label: id.replace(/^[^:]+:/, ''), role, capabilities: ['inspect'] };
}

function edge(source: string, target: string, label = 'breed'): GraphEdgeVM {
  return { id: `${source}->${target}:${label}`, source, target, label, role: 'active_path' };
}

function chainScene(): GraphScene {
  return {
    nodes: [node('poke:donor', 'donor'), node('poke:bridge', 'bridge'), node('poke:target', 'target')],
    edges: [edge('poke:donor', 'poke:bridge', 'Water 1'), edge('poke:bridge', 'poke:target', 'Breed')],
    paths: [{ id: 'path-1', rank: 1, title: 'donor -> target', nodeIds: [], edgeIds: [] }],
    activePathId: 'path-1',
  };
}

function eggBridgeScene(): GraphScene {
  return {
    nodes: [
      node('eg:water-1', 'context', 'egg_group'),
      node('poke:horsea', 'bridge'),
      node('eg:dragon', 'context', 'egg_group'),
    ],
    edges: [edge('eg:water-1', 'poke:horsea', 'Egg Group A'), edge('poke:horsea', 'eg:dragon', 'Egg Group B')],
    paths: [],
    activePathId: null,
  };
}

function expectFinite(scene: GraphScene, intent: QueryIntent, mobile = false): void {
  const { nodes, edges } = layoutGraph(scene, intent, { mobile });
  expect(nodes).toHaveLength(scene.nodes.length);
  for (const laidOut of nodes) {
    expect(Number.isFinite(laidOut.x)).toBe(true);
    expect(Number.isFinite(laidOut.y)).toBe(true);
    expect(laidOut.width).toBe(NODE_WIDTH);
    expect(laidOut.height).toBe(NODE_HEIGHT);
  }
  expect(edges).toHaveLength(scene.edges.length);
  edges.forEach((laidOut, index) => {
    expect(laidOut.id).toBe(scene.edges[index]!.id);
    expect(laidOut.source).toBe(scene.edges[index]!.source);
    expect(laidOut.target).toBe(scene.edges[index]!.target);
    expect(laidOut.vm).toBe(scene.edges[index]);
  });
}

describe('layoutGraph', () => {
  it('produces finite, size-correct coordinates and maps every edge for all intents', () => {
    const scene = chainScene();
    expectFinite(scene, 'breeding_plan');
    expectFinite(scene, 'evolution_path');
    expectFinite(scene, 'evolution_path', true);
    expectFinite(eggBridgeScene(), 'egg_bridge');
  });

  it('orders a breeding DAG left-to-right and a mobile evolution tree top-to-bottom', () => {
    const scene = chainScene();
    const lr = layoutGraph(scene, 'breeding_plan');
    expect(lr.nodes[0]!.x).toBeLessThan(lr.nodes[1]!.x);
    expect(lr.nodes[1]!.x).toBeLessThan(lr.nodes[2]!.x);

    const tb = layoutGraph(scene, 'evolution_path', { mobile: true });
    expect(tb.nodes[0]!.y).toBeLessThan(tb.nodes[1]!.y);
    expect(tb.nodes[1]!.y).toBeLessThan(tb.nodes[2]!.y);

    const desktopTree = layoutGraph(scene, 'evolution_path');
    expect(desktopTree.nodes[0]!.x).toBeLessThan(desktopTree.nodes[2]!.x);
  });

  it('places egg_bridge scenes in three ordered columns (A -> bridge -> B)', () => {
    const { nodes } = layoutGraph(eggBridgeScene(), 'egg_bridge');
    const groupA = nodes.find((n) => n.id === 'eg:water-1')!;
    const bridge = nodes.find((n) => n.id === 'poke:horsea')!;
    const groupB = nodes.find((n) => n.id === 'eg:dragon')!;

    expect(groupA.x).toBeLessThan(bridge.x);
    expect(bridge.x).toBeLessThan(groupB.x);
    expect(new Set([groupA.x, bridge.x, groupB.x]).size).toBe(3);
  });

  it('is deterministic and never mutates the input scene', () => {
    const scene = eggBridgeScene();
    const snapshot = JSON.parse(JSON.stringify(scene)) as unknown;
    const first = layoutGraph(scene, 'egg_bridge');
    const second = layoutGraph(scene, 'egg_bridge');
    expect(second).toEqual(first);
    expect(JSON.parse(JSON.stringify(scene)) as unknown).toEqual(snapshot);
  });

  it('lays the merged focus scene out vertically on mobile and left-to-right on desktop', () => {
    const scene = chainScene();
    const mobile = layoutFocusedGraph(scene, { mobile: true });
    const desktop = layoutFocusedGraph(scene, { mobile: false });

    const yOf = (layout: ReturnType<typeof layoutFocusedGraph>, id: string) => layout.nodes.find((n) => n.id === id)!.y;
    const xOf = (layout: ReturnType<typeof layoutFocusedGraph>, id: string) => layout.nodes.find((n) => n.id === id)!.x;

    expect(yOf(mobile, 'poke:donor')).toBeLessThan(yOf(mobile, 'poke:bridge'));
    expect(yOf(mobile, 'poke:bridge')).toBeLessThan(yOf(mobile, 'poke:target'));
    expect(xOf(desktop, 'poke:donor')).toBeLessThan(xOf(desktop, 'poke:bridge'));
    expect(xOf(desktop, 'poke:bridge')).toBeLessThan(xOf(desktop, 'poke:target'));
  });
});
