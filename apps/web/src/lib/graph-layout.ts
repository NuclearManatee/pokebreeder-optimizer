import * as dagre from '@dagrejs/dagre';
import type { GraphEdgeVM, GraphNodeVM, GraphScene, QueryIntent } from '@pokebreeder/core';

export const NODE_WIDTH = 190;
export const NODE_HEIGHT = 72;
export const NODE_SEPARATION = 24;
export const RANK_SEPARATION = 48;

export interface LayoutNode {
  id: string;
  /** Top-left x in layout space (ready for React Flow `position`). */
  x: number;
  /** Top-left y in layout space (ready for React Flow `position`). */
  y: number;
  width: number;
  height: number;
  vm: GraphNodeVM;
}

export interface LayoutEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  role: GraphEdgeVM['role'];
  constraintTag?: string;
  vm: GraphEdgeVM;
}

export interface LayoutOptions {
  mobile?: boolean;
}

export interface GraphLayout {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
}

type LayoutDirection = 'LR' | 'TB';
type Point = { x: number; y: number };

function directionFor(intent: QueryIntent, mobile: boolean): LayoutDirection {
  return intent === 'evolution_path' && mobile ? 'TB' : 'LR';
}

function mapEdges(scene: GraphScene): LayoutEdge[] {
  return scene.edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    label: edge.label,
    role: edge.role,
    constraintTag: edge.constraintTag,
    vm: edge,
  }));
}

/** Deterministic layered layout for DAGs and evolution trees. */
function layeredLayout(scene: GraphScene, direction: LayoutDirection): Map<string, Point> {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({
    rankdir: direction,
    nodesep: NODE_SEPARATION,
    ranksep: RANK_SEPARATION,
    ranker: 'network-simplex',
  });
  graph.setDefaultEdgeLabel(() => ({}));

  const knownIds = new Set(scene.nodes.map((node) => node.id));
  for (const node of scene.nodes) {
    graph.setNode(node.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }
  for (const edge of scene.edges) {
    if (knownIds.has(edge.source) && knownIds.has(edge.target)) {
      graph.setEdge(edge.source, edge.target, {});
    }
  }

  dagre.layout(graph);

  const positions = new Map<string, Point>();
  for (const node of scene.nodes) {
    const placed = graph.node(node.id);
    const centerX = Number.isFinite(placed.x) ? placed.x : 0;
    const centerY = Number.isFinite(placed.y) ? placed.y : 0;
    positions.set(node.id, {
      x: centerX - NODE_WIDTH / 2,
      y: centerY - NODE_HEIGHT / 2,
    });
  }
  return positions;
}

/**
 * Fixed EggGroup A -> bridge -> EggGroup B columns. Dagre's layered pass is
 * intentionally bypassed here so the tripartite contract cannot drift with
 * alternative solution counts or edge weights.
 */
function tripartiteLayout(scene: GraphScene, reference?: Map<string, Point>): Map<string, Point> {
  const inDegree = new Map<string, number>();
  const outDegree = new Map<string, number>();
  for (const node of scene.nodes) {
    inDegree.set(node.id, 0);
    outDegree.set(node.id, 0);
  }
  for (const edge of scene.edges) {
    if (inDegree.has(edge.target) && outDegree.has(edge.source)) {
      inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
      outDegree.set(edge.source, (outDegree.get(edge.source) ?? 0) + 1);
    }
  }

  const columns: GraphNodeVM[][] = [[], [], []];
  for (const node of scene.nodes) {
    const inbound = inDegree.get(node.id) ?? 0;
    const outbound = outDegree.get(node.id) ?? 0;
    let column: 0 | 1 | 2;
    if (node.kind === 'egg_group') {
      column = outbound > 0 && inbound === 0 ? 0 : 2;
    } else if (node.role === 'bridge') {
      column = 1;
    } else if (inbound > 0 && outbound > 0) {
      column = 1;
    } else {
      column = outbound > 0 ? 0 : 2;
    }
    columns[column]!.push(node);
  }

  const sortNodes = (a: GraphNodeVM, b: GraphNodeVM): number => {
    const aY = reference?.get(a.id)?.y ?? 0;
    const bY = reference?.get(b.id)?.y ?? 0;
    if (aY !== bY) return aY - bY;
    if (a.label !== b.label) return a.label < b.label ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return 0;
  };
  for (const column of columns) column.sort(sortNodes);

  const maxCount = Math.max(1, ...columns.map((column) => column.length));
  const columnHeight = (count: number): number =>
    count === 0 ? 0 : count * NODE_HEIGHT + (count - 1) * NODE_SEPARATION;
  const maxHeight = columnHeight(maxCount);

  const positions = new Map<string, Point>();
  columns.forEach((column, index) => {
    const offsetY = Math.max(0, (maxHeight - columnHeight(column.length)) / 2);
    column.forEach((node, row) => {
      positions.set(node.id, {
        x: index * (NODE_WIDTH + RANK_SEPARATION),
        y: offsetY + row * (NODE_HEIGHT + NODE_SEPARATION),
      });
    });
  });
  return positions;
}

/**
 * Pure, side-effect-free layout of a semantic `GraphScene`. The scene itself is
 * never mutated; coordinates are top-left values ready for React Flow.
 */
function toLayout(scene: GraphScene, positions: Map<string, Point>): GraphLayout {
  const nodes: LayoutNode[] = scene.nodes.map((vm) => {
    const point = positions.get(vm.id) ?? { x: 0, y: 0 };
    return {
      id: vm.id,
      x: point.x,
      y: point.y,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      vm,
    };
  });

  return { nodes, edges: mapEdges(scene) };
}

export function layoutGraph(
  scene: GraphScene,
  intent: QueryIntent,
  options: LayoutOptions = {}
): GraphLayout {
  const mobile = options.mobile === true;
  // Every intent gets a deterministic dagre pass with the contract's rankdir.
  // egg_bridge then snaps that result into fixed A -> bridge -> B columns.
  const layered = layeredLayout(scene, directionFor(intent, mobile));
  const positions = intent === 'egg_bridge' ? tripartiteLayout(scene, layered) : layered;
  return toLayout(scene, positions);
}

/**
 * Layered layout for the merged MEMORY + route drill-down scene. Unlike
 * `layoutGraph`, it never snaps egg_bridge into fixed columns (the overview
 * context would be scrambled); the mobile variant is vertical (top-to-bottom).
 */
export function layoutFocusedGraph(scene: GraphScene, options: LayoutOptions = {}): GraphLayout {
  return toLayout(scene, layeredLayout(scene, options.mobile === true ? 'TB' : 'LR'));
}
