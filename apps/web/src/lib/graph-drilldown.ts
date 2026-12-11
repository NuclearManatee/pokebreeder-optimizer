import type { GraphEdgeVM, GraphNodeVM, GraphPathVM, GraphScene } from '@pokebreeder/core';

import { overviewToScene, type MemoryOverview } from '../engine/memory-overview';

/** Hard cap on combined React Flow nodes + edges in a focused drill-down. */
export const DRILLDOWN_MAX_ELEMENTS = 120;
export const ASSOCIATION_EDGE_LABEL = 'member of';
export const NO_EGG_GROUP_LINK_NOTE = 'No Egg Group link in overview';

const RESULT_EGG_GROUP_PREFIX = 'eg:';
const OVERVIEW_EGG_GROUP_PREFIX = 'egg-group:';

/** Overview node id for an Egg Group slug (`egg-group:<slug>`). */
export function overviewEggGroupId(slug: string): string {
  return `${OVERVIEW_EGG_GROUP_PREFIX}${slug}`;
}

/** Egg Group slug of a solver result node id (`eg:<slug>`), or null for other nodes. */
export function resultEggGroupSlug(id: string): string | null {
  return id.startsWith(RESULT_EGG_GROUP_PREFIX) ? id.slice(RESULT_EGG_GROUP_PREFIX.length) : null;
}

function remapNodeId(id: string): string {
  const slug = resultEggGroupSlug(id);
  return slug === null ? id : overviewEggGroupId(slug);
}

export interface GraphFocusTarget {
  pathId: string;
  title: string;
  /** Active route nodes plus the Egg Groups their Pokémon belong to. */
  nodeIds: string[];
  /** Active route nodes only; the viewport fits these so the route fills the canvas. */
  pathNodeIds: string[];
  /** Solver route edges of the active path (route steps). */
  routeEdgeIds: string[];
  /** Overview association connectors from the active path's Pokémon to their groups. */
  associationEdgeIds: string[];
}

export interface GraphDrilldown {
  scene: GraphScene;
  focus: GraphFocusTarget;
  /** True when overview context links were omitted to respect the element cap. */
  contextCondensed: boolean;
  /** Alternatives dropped by the cap; the active path is never dropped. */
  omittedAlternatives: number;
  /** Combined node + edge count, always <= DRILLDOWN_MAX_ELEMENTS. */
  elementCount: number;
}

interface PathPlan {
  pathNodeIds: string[];
  pathEdgeIds: string[];
  nodes: GraphNodeVM[];
  edges: GraphEdgeVM[];
  associations: GraphEdgeVM[];
  size: number;
}

/**
 * Merges the MEMORY overview (context) with a solved result graph (route) into
 * one scene and a focus target. Result Egg Group ids are remapped onto overview
 * ids, path ids are preserved, and the combined size is capped at 120: overview
 * nodes, then the active path, then whole alternatives in rank order, then
 * overview links in id order. Returns null when there is no active path to focus.
 */
export function buildGraphDrilldown(
  overview: MemoryOverview,
  graph: GraphScene,
  activePathId: string | null
): GraphDrilldown | null {
  const activePath = graph.paths.find((path) => path.id === activePathId);
  if (!activePath) return null;

  const overviewScene = overviewToScene(overview);
  const overviewNodeIds = new Set(overviewScene.nodes.map((node) => node.id));
  const includedNodes = new Map<string, GraphNodeVM>();
  for (const node of overviewScene.nodes) includedNodes.set(node.id, node);

  const resultNodes = new Map<string, GraphNodeVM>();
  for (const node of graph.nodes) {
    const id = remapNodeId(node.id);
    resultNodes.set(id, annotateResultNode(node, id, overview));
  }

  const edgeIdMap = new Map<string, string>();
  const routeEdges = new Map<string, GraphEdgeVM>();
  for (const edge of graph.edges) {
    const source = remapNodeId(edge.source);
    const target = remapNodeId(edge.target);
    const id = source === edge.source && target === edge.target ? edge.id : `${source}->${target}:${edge.label}`;
    edgeIdMap.set(edge.id, id);
    if (!routeEdges.has(id)) routeEdges.set(id, { ...edge, id, source, target });
  }

  const includedEdges = new Map<string, GraphEdgeVM>();
  const includedPaths: GraphPathVM[] = [];
  const elementCount = (): number => includedNodes.size + includedEdges.size;

  const planPath = (path: GraphPathVM): PathPlan => {
    const plan: PathPlan = { pathNodeIds: [], pathEdgeIds: [], nodes: [], edges: [], associations: [], size: 0 };
    const seenNodes = new Set<string>();
    for (const rawId of path.nodeIds) {
      const id = remapNodeId(rawId);
      const vm = resultNodes.get(id);
      if (!vm) continue;
      plan.pathNodeIds.push(id);
      if (!includedNodes.has(id) && !seenNodes.has(id)) {
        seenNodes.add(id);
        plan.nodes.push(vm);
      }
    }
    const seenEdges = new Set<string>();
    for (const rawId of path.edgeIds) {
      const id = edgeIdMap.get(rawId);
      const edge = id ? routeEdges.get(id) : undefined;
      if (!id || !edge) continue;
      plan.pathEdgeIds.push(id);
      if (!includedEdges.has(id) && !seenEdges.has(id)) {
        seenEdges.add(id);
        plan.edges.push(edge);
      }
    }
    for (const id of plan.pathNodeIds) {
      const vm = resultNodes.get(id);
      const family = vm?.meta?.baseStageSlug;
      if (!vm || vm.kind !== 'pokemon' || typeof family !== 'string') continue;
      for (const slug of overview.familyToEggGroups.get(family) ?? []) {
        const groupId = overviewEggGroupId(slug);
        if (!overviewNodeIds.has(groupId)) continue;
        const assocId = `assoc:${id}->${groupId}`;
        if (includedEdges.has(assocId) || plan.associations.some((edge) => edge.id === assocId)) continue;
        plan.associations.push({
          id: assocId,
          source: id,
          target: groupId,
          label: ASSOCIATION_EDGE_LABEL,
          role: 'context',
        });
      }
    }
    plan.size = plan.nodes.length + plan.edges.length + plan.associations.length;
    return plan;
  };

  const applyPlan = (path: GraphPathVM, plan: PathPlan): void => {
    for (const node of plan.nodes) includedNodes.set(node.id, node);
    for (const edge of [...plan.edges, ...plan.associations]) includedEdges.set(edge.id, edge);
    includedPaths.push({
      id: path.id,
      rank: path.rank,
      title: path.title,
      nodeIds: plan.pathNodeIds,
      edgeIds: plan.pathEdgeIds,
    });
  };

  const activePlan = planPath(activePath);
  applyPlan(activePath, activePlan);

  const alternatives = graph.paths
    .filter((path) => path.id !== activePath.id)
    .sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let omittedAlternatives = 0;
  for (const path of alternatives) {
    const plan = planPath(path);
    if (elementCount() + plan.size <= DRILLDOWN_MAX_ELEMENTS) applyPlan(path, plan);
    else omittedAlternatives += 1;
  }

  let contextCondensed = false;
  for (const edge of overviewScene.edges) {
    if (elementCount() < DRILLDOWN_MAX_ELEMENTS) includedEdges.set(edge.id, edge);
    else contextCondensed = true;
  }

  const groupIds = activePlan.associations.map((edge) => edge.target);
  const focusNodeIds = [...new Set([...activePlan.pathNodeIds, ...groupIds])];

  const scene: GraphScene = {
    nodes: [...includedNodes.values()],
    edges: [...includedEdges.values()],
    paths: includedPaths,
    activePathId: activePath.id,
  };

  return {
    scene,
    focus: {
      pathId: activePath.id,
      title: activePath.title,
      nodeIds: focusNodeIds,
      pathNodeIds: activePlan.pathNodeIds,
      routeEdgeIds: activePlan.pathEdgeIds,
      associationEdgeIds: activePlan.associations.map((edge) => edge.id),
    },
    contextCondensed,
    omittedAlternatives,
    elementCount: scene.nodes.length + scene.edges.length,
  };
}

function annotateResultNode(node: GraphNodeVM, id: string, overview: MemoryOverview): GraphNodeVM {
  const base: GraphNodeVM = node.id === id ? node : { ...node, id };
  if (base.kind === 'egg_group') return base;
  const family = base.meta?.baseStageSlug;
  const linked =
    base.kind === 'pokemon' && typeof family === 'string' && (overview.familyToEggGroups.get(family)?.length ?? 0) > 0;
  if (linked) return base;
  return { ...base, subtitle: base.subtitle ? `${base.subtitle} · ${NO_EGG_GROUP_LINK_NOTE}` : NO_EGG_GROUP_LINK_NOTE };
}
