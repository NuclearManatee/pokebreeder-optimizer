import type { GraphEdgeVM, GraphNodeVM, GraphScene } from '@pokebreeder/core';

/**
 * App-local MEMORY overview: one node per Egg Group and one link per pair of
 * Egg Groups that share at least one breedable base-stage family. It is an
 * aggregate of the breeding structure, not every seed Pokémon node.
 */
export const OVERVIEW_MAX_NODES = 15;
export const OVERVIEW_MAX_LINKS = 105;

export interface OverviewGroupRow {
  slug: string;
  name: string;
}

export interface OverviewPairRow {
  a: string;
  b: string;
  families: number;
}

export interface OverviewMembershipRow {
  family: string;
  slug: string;
}

export interface MemoryOverviewNode {
  id: string;
  slug: string;
  label: string;
}

export interface MemoryOverviewLink {
  id: string;
  source: string;
  target: string;
  families: number;
}

export interface MemoryOverview {
  nodes: MemoryOverviewNode[];
  links: MemoryOverviewLink[];
  /**
   * App-local metadata for drill-down association connectors: breedable
   * base-stage family -> sorted Egg Group slugs. Never drawn as family nodes.
   */
  familyToEggGroups: ReadonlyMap<string, readonly string[]>;
}

/** Fixed read-only aggregation: Egg Group nodes. */
export const OVERVIEW_GROUPS_CYPHER = 'MATCH (eg:EggGroup) RETURN eg.slug AS slug, eg.name AS name ORDER BY slug';

/**
 * Fixed read-only aggregation: distinct breedable base-stage families per
 * Egg Group pair. Both orientations are returned; `buildMemoryOverview`
 * normalizes and de-duplicates them.
 */
export const OVERVIEW_PAIRS_CYPHER = [
  'MATCH (a:EggGroup)<-[:IN_EGG_GROUP]-(p:Pokemon)-[:IN_EGG_GROUP]->(b:EggGroup)',
  'WHERE p.canBreed = true',
  'RETURN a.slug AS a, b.slug AS b, count(DISTINCT p.baseStageSlug) AS families',
  'ORDER BY a, b',
].join(' ');

/**
 * Fixed read-only aggregation: breedable base-stage family -> Egg Group
 * membership. Same `canBreed` semantics as the pair aggregation, so the
 * association connectors agree with the overview links.
 */
export const OVERVIEW_MEMBERSHIP_CYPHER = [
  'MATCH (p:Pokemon)-[:IN_EGG_GROUP]->(eg:EggGroup)',
  'WHERE p.canBreed = true',
  'RETURN DISTINCT p.baseStageSlug AS family, eg.slug AS slug',
  'ORDER BY family, slug',
].join(' ');

const nodeIdFor = (slug: string): string => `egg-group:${slug}`;

/** Pure, deterministic, bounded: <= 15 nodes and <= 105 links by construction. */
export function buildMemoryOverview(
  groups: readonly OverviewGroupRow[],
  pairs: readonly OverviewPairRow[],
  memberships: readonly OverviewMembershipRow[] = []
): MemoryOverview {
  const seen = new Set<string>();
  const nodes: MemoryOverviewNode[] = [];
  for (const group of [...groups].sort((x, y) => (x.slug < y.slug ? -1 : x.slug > y.slug ? 1 : 0))) {
    if (seen.has(group.slug) || nodes.length >= OVERVIEW_MAX_NODES) continue;
    seen.add(group.slug);
    nodes.push({ id: nodeIdFor(group.slug), slug: group.slug, label: group.name || group.slug });
  }

  const known = new Set(nodes.map((node) => node.slug));
  const links = new Map<string, MemoryOverviewLink>();
  for (const pair of pairs) {
    if (pair.a === pair.b || pair.families <= 0) continue;
    if (!known.has(pair.a) || !known.has(pair.b)) continue;
    const [first, second] = pair.a < pair.b ? [pair.a, pair.b] : [pair.b, pair.a];
    const id = `egg-link:${first}:${second}`;
    if (links.has(id)) continue;
    links.set(id, {
      id,
      source: nodeIdFor(first),
      target: nodeIdFor(second),
      families: Math.trunc(pair.families),
    });
  }

  const sortedLinks = [...links.values()]
    .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    .slice(0, OVERVIEW_MAX_LINKS);

  const memberGroups = new Map<string, Set<string>>();
  for (const row of memberships) {
    if (!row.family || !known.has(row.slug)) continue;
    const set = memberGroups.get(row.family) ?? new Set<string>();
    set.add(row.slug);
    memberGroups.set(row.family, set);
  }
  const familyToEggGroups = new Map<string, readonly string[]>(
    [...memberGroups.keys()]
      .sort()
      .map((family): [string, readonly string[]] => [family, [...memberGroups.get(family)!].sort()])
  );
  return { nodes, links: sortedLinks, familyToEggGroups };
}

/** Projects the overview onto the shared GraphScene shape (context role, no paths). */
export function overviewToScene(overview: MemoryOverview): GraphScene {
  const nodes: GraphNodeVM[] = overview.nodes.map((node) => ({
    id: node.id,
    kind: 'egg_group',
    label: node.label,
    subtitle: 'Egg Group',
    role: 'context',
    capabilities: [],
    meta: { eggGroupSlug: node.slug },
  }));
  const edges: GraphEdgeVM[] = overview.links.map((link) => ({
    id: link.id,
    source: link.source,
    target: link.target,
    label: `${link.families} famil${link.families === 1 ? 'y' : 'ies'}`,
    role: 'context',
  }));
  return { nodes, edges, paths: [], activePathId: null };
}
