import type { BreederQueryIR } from '../contracts/query-ir.js';
import type {
  EngineTurnResult,
  QueryExecutionTrace,
} from '../contracts/engine-port.js';
import type {
  GraphEdgeVM,
  GraphNodeBadge,
  GraphNodeVM,
  GraphPathVM,
  GraphScene,
  ResultCard,
} from '../contracts/graph-vm.js';
import type {
  RankedBreedingPlanSolution,
  RankedEggBridgeSolution,
  RankedEvolutionPathSolution,
  RankedSolution,
  SolveResponse,
} from '../contracts/solver-types.js';
import { formatNatureStatLabel, getCanonicalEntityName } from '../dsl/entity-resolver.js';
import { toActionSolution } from '../solver/brain-payload.js';

function addNodeIfAbsent(map: Map<string, GraphNodeVM>, node: GraphNodeVM): void {
  if (!map.has(node.id)) {
    map.set(node.id, node);
  }
}

function makePokemonNode(
  id: string,
  label: string,
  role: GraphNodeVM['role'],
  baseStageSlug: string,
  pokemonSlug: string,
  badges: GraphNodeBadge[] = [],
  subtitle?: string
): GraphNodeVM {
  return {
    id,
    kind: 'pokemon',
    label,
    subtitle,
    role,
    badges,
    capabilities:
      role === 'target'
        ? ['inspect', 'exclude-pokemon']
        : ['inspect', 'set-as-target', 'exclude-pokemon'],
    meta: { baseStageSlug, pokemonSlug },
  };
}

function buildEmptyGraphScene(ir: BreederQueryIR): GraphScene {
  const nodes: GraphNodeVM[] = [];
  const badges: GraphNodeBadge[] = [{ text: 'NO ROUTE', tone: 'blocked' }];

  if (ir.intent === 'egg_bridge') {
    if (ir.entities.groupA) {
      nodes.push({
        id: `eg:${ir.entities.groupA}`,
        kind: 'egg_group',
        label: getCanonicalEntityName('egg_group', ir.entities.groupA),
        role: 'target',
        badges,
        capabilities: ['inspect'],
      });
    }
    if (ir.entities.groupB) {
      nodes.push({
        id: `eg:${ir.entities.groupB}`,
        kind: 'egg_group',
        label: getCanonicalEntityName('egg_group', ir.entities.groupB),
        role: 'target',
        badges,
        capabilities: ['inspect'],
      });
    }
  } else {
    const focusSlug =
      ir.entities.targetPokemon ?? ir.entities.toPokemon ?? ir.entities.fromPokemon;
    if (focusSlug) {
      nodes.push(
        makePokemonNode(
          `poke:${focusSlug}`,
          getCanonicalEntityName('pokemon', focusSlug),
          'target',
          focusSlug,
          focusSlug,
          badges,
          'Active constraints yielded 0 routes'
        )
      );
    } else if (ir.entities.nature) {
      nodes.push({
        id: `nat:${ir.entities.nature}`,
        kind: 'nature',
        label: getCanonicalEntityName('nature', ir.entities.nature),
        role: 'target',
        badges,
        capabilities: ['inspect'],
      });
    } else if (ir.entities.natureUp || ir.entities.natureDown) {
      // B02-L02: a nature-stat lookup with no named nature still gets a
      // target node describing the requested stat modifiers.
      const parts: string[] = [];
      if (ir.entities.natureUp) parts.push(`+${formatNatureStatLabel(ir.entities.natureUp)}`);
      if (ir.entities.natureDown) parts.push(`-${formatNatureStatLabel(ir.entities.natureDown)}`);
      nodes.push({
        id: `nat-stat:${ir.entities.natureUp ?? 'none'}/${ir.entities.natureDown ?? 'none'}`,
        kind: 'nature',
        label: `Nature ${parts.join(' / ')}`,
        role: 'target',
        badges,
        capabilities: ['inspect'],
      });
    }
  }

  // Zero dynamic `pruned` edges in v1 (`domain-ui-decoupling` §1.4)
  return { nodes, edges: [], paths: [], activePathId: null };
}

function buildCardForSolution(sol: RankedSolution, rank: number, pathId: string): ResultCard {
  const action = toActionSolution(sol);
  const badges: GraphNodeBadge[] = [];
  if (rank === 1) badges.push({ text: 'TOP 1', tone: 'accent' });

  if (sol.kind === 'evolution_path') {
    const ep = sol as RankedEvolutionPathSolution;
    const title = ep.path.map((n) => n.name).join(' -> ');
    if (ep.edges.some((e) => e.requiresTrade)) badges.push({ text: 'Trade', tone: 'warn' });
    if (ep.edges.some((e) => e.requiresItem)) badges.push({ text: 'Item', tone: 'neutral' });
    return {
      id: `card-${rank}`,
      rank,
      pathId,
      isTop1: rank === 1,
      title,
      subtitle: action.summaryTag,
      badges,
      steps: action.steps,
      notes: ep.notes,
    };
  }

  if (sol.kind === 'egg_bridge') {
    const eb = sol as RankedEggBridgeSolution;
    badges.push({
      text: eb.bidirectional ? 'Bidirectional' : 'One-Way',
      tone: eb.bidirectional ? 'accent' : 'warn',
    });
    return {
      id: `card-${rank}`,
      rank,
      pathId,
      isTop1: rank === 1,
      title: `${eb.bridge.name} (${eb.groupA.name} <-> ${eb.groupB.name})`,
      subtitle: action.summaryTag,
      badges,
      steps: action.steps,
      notes: eb.notes,
    };
  }

  const bp = sol as RankedBreedingPlanSolution;
  let title = bp.target.name;
  if (bp.subKind === 'nature_lookup' && bp.natureResult) {
    const mod = bp.natureResult.isNeutral
      ? 'Neutral'
      : `+${formatNatureStatLabel(bp.natureResult.increasedStat)} / -${formatNatureStatLabel(bp.natureResult.decreasedStat)}`;
    title = `${bp.natureResult.name} (${mod})`;
  } else if (bp.subKind === 'hatch_booster') {
    title = `${bp.target.name} · ${bp.hatchBoosterAbility?.name ?? 'Booster'}`;
  } else if (bp.subKind === 'partner_compat' && bp.partner) {
    title = `${bp.target.name} + ${bp.partner.name}`;
  } else if (bp.donor && bp.move) {
    title = `${bp.donor.name} -> ${bp.target.name} (${bp.move.name})`;
  }

  if (bp.subKind === 'mirror_herb') badges.push({ text: 'Mirror Herb', tone: 'accent' });
  if (bp.donorSpecialItem === 'light-ball') badges.push({ text: 'Light Ball', tone: 'warn' });
  if (bp.usesDitto) badges.push({ text: 'Ditto', tone: 'neutral' });
  if (bp.target.requiresEverstoneForForm) badges.push({ text: 'Everstone', tone: 'warn' });

  return {
    id: `card-${rank}`,
    rank,
    pathId,
    isTop1: rank === 1,
    title,
    subtitle: action.summaryTag,
    badges,
    steps: action.steps,
    notes: bp.notes,
  };
}

function buildSolvedGraphScene(solutions: readonly RankedSolution[]): {
  graph: GraphScene;
  cards: ResultCard[];
} {
  const nodeMap = new Map<string, GraphNodeVM>();
  const edgeMap = new Map<string, GraphEdgeVM>();
  const paths: GraphPathVM[] = [];
  const cards: ResultCard[] = [];

  solutions.forEach((sol, idx) => {
    const rank = idx + 1;
    const pathId = `path-${rank}`;
    const isTop = rank === 1;
    const edgeRole = isTop ? 'active_path' : 'alternative_path';
    const pathNodeIds: string[] = [];
    const pathEdgeIds: string[] = [];

    const pushEdge = (source: string, target: string, label: string, constraintTag?: string) => {
      const id = `${source}->${target}:${label}`;
      if (!edgeMap.has(id)) {
        edgeMap.set(id, { id, source, target, label, role: edgeRole, constraintTag });
      } else if (isTop) {
        edgeMap.get(id)!.role = 'active_path';
      }
      pathEdgeIds.push(id);
    };

    if (sol.kind === 'evolution_path') {
      const ep = sol as RankedEvolutionPathSolution;
      ep.path.forEach((n, i) => {
        const nid = `poke:${n.slug}`;
        const role: GraphNodeVM['role'] =
          i === ep.path.length - 1 ? 'target' : i === 0 ? 'donor' : 'intermediate';
        addNodeIfAbsent(nodeMap, makePokemonNode(nid, n.name, role, n.baseStageSlug, n.slug));
        pathNodeIds.push(nid);
      });
      ep.edges.forEach((e) => {
        const tag = e.requiresTrade ? 'trade' : e.requiresItem ? 'evo_items' : undefined;
        const lbl = e.minLevel ? `Lv. ${e.minLevel}` : e.item ? e.item : e.trigger;
        pushEdge(`poke:${e.from}`, `poke:${e.to}`, lbl, tag);
      });
      paths.push({
        id: pathId,
        rank,
        title: ep.path.map((n) => n.name).join(' -> '),
        nodeIds: pathNodeIds,
        edgeIds: pathEdgeIds,
      });
    } else if (sol.kind === 'egg_bridge') {
      const eb = sol as RankedEggBridgeSolution;
      const gaId = `eg:${eb.groupA.slug}`;
      const gbId = `eg:${eb.groupB.slug}`;
      const brId = `poke:${eb.bridge.slug}`;
      addNodeIfAbsent(nodeMap, {
        id: gaId,
        kind: 'egg_group',
        label: eb.groupA.name,
        role: 'context',
        capabilities: ['inspect'],
      });
      addNodeIfAbsent(nodeMap, {
        id: gbId,
        kind: 'egg_group',
        label: eb.groupB.name,
        role: 'context',
        capabilities: ['inspect'],
      });
      addNodeIfAbsent(
        nodeMap,
        makePokemonNode(
          brId,
          eb.bridge.name,
          'bridge',
          eb.bridge.baseStageSlug,
          eb.bridge.slug,
          [{ text: eb.bidirectional ? '50/50' : 'One-Way', tone: eb.bidirectional ? 'accent' : 'warn' }]
        )
      );
      pathNodeIds.push(gaId, brId, gbId);
      pushEdge(gaId, brId, 'Egg Group A');
      pushEdge(brId, gbId, 'Egg Group B');
      paths.push({
        id: pathId,
        rank,
        title: eb.bridge.name,
        nodeIds: pathNodeIds,
        edgeIds: pathEdgeIds,
      });
    } else {
      const bp = sol as RankedBreedingPlanSolution;
      if (bp.subKind === 'nature_lookup' && bp.natureResult) {
        const nid = `nat:${bp.natureResult.slug}`;
        addNodeIfAbsent(nodeMap, {
          id: nid,
          kind: 'nature',
          label: bp.natureResult.name,
          role: 'target',
          capabilities: ['inspect'],
        });
        pathNodeIds.push(nid);
      } else if (bp.subKind === 'hatch_booster') {
        const tid = `poke:${bp.target.slug}`;
        addNodeIfAbsent(
          nodeMap,
          makePokemonNode(tid, bp.target.name, 'target', bp.target.baseStageSlug, bp.target.slug, [
            { text: bp.hatchBoosterAbility?.name ?? 'Booster', tone: 'accent' },
          ])
        );
        pathNodeIds.push(tid);
      } else if (bp.subKind === 'partner_compat' && bp.partner) {
        const tid = `poke:${bp.target.slug}`;
        const pid = `poke:${bp.partner.slug}`;
        addNodeIfAbsent(nodeMap, makePokemonNode(tid, bp.target.name, 'target', bp.target.baseStageSlug, bp.target.slug));
        addNodeIfAbsent(nodeMap, makePokemonNode(pid, bp.partner.name, 'donor', bp.partner.baseStageSlug, bp.partner.slug));
        pathNodeIds.push(pid, tid);
        pushEdge(pid, tid, bp.sharedEggGroups[0]?.name ?? 'Compatible');
      } else if (bp.donor) {
        const donorId = `poke:${bp.donor.slug}`;
        addNodeIfAbsent(
          nodeMap,
          makePokemonNode(donorId, bp.donor.name, 'donor', bp.donor.baseStageSlug, bp.donor.slug)
        );
        pathNodeIds.push(donorId);
        let prevId = donorId;

        for (let i = 0; i < bp.bridges.length; i++) {
          const br = bp.bridges[i]!;
          const brId = `poke:${br.slug}`;
          addNodeIfAbsent(
            nodeMap,
            makePokemonNode(brId, br.name, 'bridge', br.baseStageSlug, br.slug)
          );
          const egLabel = bp.sharedEggGroups[bp.sharedEggGroups.length - 1 - i]?.name ?? 'Breed';
          pushEdge(prevId, brId, egLabel);
          pathNodeIds.push(brId);
          prevId = brId;
        }

        const targetId = `poke:${bp.target.slug}`;
        addNodeIfAbsent(
          nodeMap,
          makePokemonNode(targetId, bp.target.name, 'target', bp.target.baseStageSlug, bp.target.slug)
        );
        if (prevId !== targetId) {
          const finalLabel =
            bp.subKind === 'mirror_herb'
              ? 'Mirror Herb Picnic'
              : bp.sharedEggGroups[0]?.name ?? 'Breed';
          pushEdge(prevId, targetId, finalLabel);
          pathNodeIds.push(targetId);
        }
      } else {
        const targetId = `poke:${bp.target.slug}`;
        addNodeIfAbsent(
          nodeMap,
          makePokemonNode(targetId, bp.target.name, 'target', bp.target.baseStageSlug, bp.target.slug)
        );
        pathNodeIds.push(targetId);
      }

      paths.push({
        id: pathId,
        rank,
        title: bp.donor ? `${bp.donor.name} -> ${bp.target.name}` : bp.target.name,
        nodeIds: pathNodeIds,
        edgeIds: pathEdgeIds,
      });
    }

    cards.push(buildCardForSolution(sol, rank, pathId));
  });

  return {
    graph: {
      nodes: Array.from(nodeMap.values()),
      edges: Array.from(edgeMap.values()),
      paths,
      activePathId: paths[0]?.id ?? null,
    },
    cards,
  };
}

/**
 * Maps a core SolveResponse into an application-level EngineTurnResult (`solved` or `empty`)
 * with purely typographic/geometric GraphScene and structured ResultCard[].
 */
export function mapSolveToTurnResult(
  ir: BreederQueryIR,
  solve: SolveResponse,
  trace: QueryExecutionTrace,
  prose?: string
): Extract<EngineTurnResult, { kind: 'solved' | 'empty' }> {
  if (solve.status === 'empty' || solve.solutions.length === 0) {
    return {
      kind: 'empty',
      query: ir,
      solve,
      graph: buildEmptyGraphScene(ir),
      trace,
      ...(prose !== undefined ? { prose } : {}),
    };
  }

  const { graph, cards } = buildSolvedGraphScene(solve.solutions);
  return {
    kind: 'solved',
    query: ir,
    solve,
    graph,
    cards,
    trace,
    ...(prose !== undefined ? { prose } : {}),
  };
}
