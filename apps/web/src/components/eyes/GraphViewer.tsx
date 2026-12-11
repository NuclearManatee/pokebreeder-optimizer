import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  NodeToolbar,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  type Edge,
  type NodeTypes,
} from '@xyflow/react';
import type {
  GraphAction,
  GraphNodeVM,
  GraphScene,
  NodeCapability,
  QueryIntent,
} from '@pokebreeder/core';
import { MOBILE_QUERY, useMediaQuery } from '../../app/use-media-query';
import { layoutFocusedGraph, layoutGraph, type LayoutNode } from '../../lib/graph-layout';
import type { GraphFocusTarget } from '../../lib/graph-drilldown';
import { GraphNodeCard, type GraphNodeCardNode } from './GraphNodeCard';

const nodeTypes: NodeTypes = { graphNode: GraphNodeCard };

const CAPABILITY_LABEL: Record<NodeCapability, string> = {
  inspect: 'Inspect',
  'set-as-target': 'Set as Target',
  'exclude-pokemon': 'Exclude Pokémon',
  'include-pokemon': 'Include Pokémon',
};

const ACTIVE_STROKE = '#4ade80';
const INACTIVE_STROKE = '#86efac';
const GRID_STROKE = '#133824';
/** Viewport transition for focus changes; reduced motion uses 0 (instant). */
const FOCUS_TRANSITION_MS = 450;

/** A focused drill-down target, keyed by the solve request that produced it. */
export type GraphFocus = GraphFocusTarget & { requestId: number };

export interface GraphViewerProps {
  scene: GraphScene;
  intent: QueryIntent;
  paused?: boolean;
  activePathId: string | null;
  /**
   * `result` draws a solved query with its active/alternative paths. `overview`
   * draws the MEMORY structure: neutral context edges, no capability menus.
   */
  mode?: 'result' | 'overview';
  /** Focused route over the merged MEMORY + route scene; null draws the scene unfocused. */
  focus?: GraphFocus | null;
  /** Reduced motion sets the viewport instantly; it never changes which result is focused. */
  reducedMotion?: boolean;
  /** Path selection is dispatched by ResultCards; accepted here for parent wiring symmetry. */
  onSelectPath(pathId: string): void;
  onAction(action: GraphAction): void;
}

function metaString(vm: GraphNodeVM, key: string): string {
  const value = vm.meta?.[key];
  return typeof value === 'string' ? value : vm.label;
}

function GraphSceneViewer({
  scene,
  intent,
  paused = false,
  activePathId,
  mode = 'result',
  focus = null,
  reducedMotion = false,
  onAction,
}: GraphViewerProps) {
  const mobile = useMediaQuery(MOBILE_QUERY);
  const overview = mode === 'overview';
  const focused = !overview && focus !== null;
  const direction: 'LR' | 'TB' = (focused || intent === 'evolution_path') && mobile ? 'TB' : 'LR';
  const layout = useMemo(
    () => (focused ? layoutFocusedGraph(scene, { mobile }) : layoutGraph(scene, intent, { mobile })),
    [scene, intent, mobile, focused]
  );

  const { zoomIn, zoomOut, fitView, setViewport } = useReactFlow();
  // useNodesInitialized() stays false after the nodes prop changes (new node objects
  // carry no `measured`), so the focus fit never ran. Check the measured nodes directly.
  const nodesMeasured = useStore((state) => {
    const nodes = [...state.nodeLookup.values()];
    return nodes.length > 0 && nodes.every((node) => (node.measured.width ?? 0) > 0 && (node.measured.height ?? 0) > 0);
  });
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const nodesReadyRef = useRef(false);
  /** Latest viewport target; read by the deferred (hidden-tab) refit as well. */
  const viewTargetRef = useRef<{ nodeIds: string[] | null; duration: number }>({ nodeIds: null, duration: 0 });
  const [openNodeId, setOpenNodeId] = useState<string | null>(null);
  const [inspectText, setInspectText] = useState<string | null>(null);

  const openNode = useCallback(
    (nodeId: string) => {
      if (overview) return;
      setOpenNodeId((current) => (current === nodeId ? null : nodeId));
      setInspectText(null);
    },
    [overview]
  );

  // Hidden tabs and collapsed mobile panels have zero width: no viewport work
  // happens until the canvas is laid out, then the latest target is applied.
  const applyView = useCallback((): boolean => {
    const canvas = canvasRef.current;
    if (!canvas || canvas.clientWidth === 0 || !nodesReadyRef.current) return false;
    const { nodeIds, duration } = viewTargetRef.current;
    if (nodeIds && nodeIds.length > 0) {
      void fitView({ nodes: nodeIds.map((id) => ({ id })), padding: 0.15, maxZoom: 2, duration });
    } else {
      void fitView({ padding: 0.1, duration });
    }
    return true;
  }, [fitView]);

  useEffect(() => {
    nodesReadyRef.current = nodesMeasured;
  }, [nodesMeasured]);

  useEffect(() => {
    viewTargetRef.current = {
      nodeIds: focused && focus ? focus.pathNodeIds : null,
      duration: reducedMotion ? 0 : FOCUS_TRANSITION_MS,
    };
    applyView();
  }, [scene, nodesMeasured, focus, focused, reducedMotion, applyView]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (canvas.clientWidth > 0) applyView();
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [applyView]);

  const focusNodeIds = useMemo(() => new Set(focused && focus ? focus.nodeIds : []), [focused, focus]);
  const focusEdgeIds = useMemo(() => new Set(focused && focus ? focus.routeEdgeIds : []), [focused, focus]);
  const associationEdgeIds = useMemo(
    () => new Set(focused && focus ? focus.associationEdgeIds : []),
    [focused, focus]
  );

  const nodes: GraphNodeCardNode[] = useMemo(
    () =>
      layout.nodes.map((node: LayoutNode) => ({
        id: node.id,
        type: 'graphNode' as const,
        position: { x: node.x, y: node.y },
        data: {
          vm: node.vm,
          onOpen: openNode,
          direction,
          ...(openNodeId === node.id ? { isOpen: true } : {}),
          ...(focused && !focusNodeIds.has(node.id) ? { dimmed: true } : {}),
        },
        focusable: false,
        draggable: false,
        selectable: false,
      })),
    [layout.nodes, openNode, direction, openNodeId, focused, focusNodeIds]
  );

  const edges: Edge[] = useMemo(() => {
    if (overview) {
      // Context edges: solid and neutral, never dimmed like inactive result paths.
      return layout.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        label: edge.label,
        type: 'straight',
        style: { stroke: INACTIVE_STROKE, strokeWidth: 1.5, opacity: 0.85 },
        labelStyle: { fill: INACTIVE_STROKE, fontSize: 10 },
        labelBgStyle: { fill: 'var(--color-scope-bg)' },
      }));
    }
    if (focused) {
      return layout.edges.map((edge) => {
        if (associationEdgeIds.has(edge.id)) {
          // Overview association: straight, dotted, labelled "member of" (not a route step).
          return {
            id: edge.id,
            source: edge.source,
            target: edge.target,
            label: edge.label,
            type: 'straight',
            style: { stroke: INACTIVE_STROKE, strokeWidth: 1.5, strokeDasharray: '2 4' },
            labelStyle: { fill: INACTIVE_STROKE, fontSize: 10 },
            labelBgStyle: { fill: 'var(--color-scope-bg)' },
          };
        }
        const routeStep = focusEdgeIds.has(edge.id);
        return {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          label: edge.label,
          type: routeStep ? 'smoothstep' : 'straight',
          animated: routeStep && !paused,
          style: routeStep
            ? { stroke: ACTIVE_STROKE, strokeWidth: 2.5 }
            : { stroke: INACTIVE_STROKE, strokeWidth: 1, strokeDasharray: '6 4' },
          labelStyle: { fill: routeStep ? ACTIVE_STROKE : INACTIVE_STROKE, fontSize: 10 },
          labelBgStyle: { fill: 'var(--color-scope-bg)' },
        };
      });
    }
    const activePath = scene.paths.find((path) => path.id === activePathId);
    const activeEdgeIds = new Set(activePath?.edgeIds ?? []);
    return layout.edges.map((edge) => {
      const active = activeEdgeIds.has(edge.id);
      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        label: edge.label,
        type: 'smoothstep',
        animated: active && !paused,
        style: {
          stroke: active ? ACTIVE_STROKE : INACTIVE_STROKE,
          strokeWidth: active ? 2.5 : 1.5,
          opacity: active ? 1 : 0.3,
          strokeDasharray: active ? undefined : '6 4',
        },
        labelStyle: { fill: active ? ACTIVE_STROKE : INACTIVE_STROKE, fontSize: 10 },
      };
    });
  }, [layout.edges, scene.paths, activePathId, paused, overview, focused, focusEdgeIds, associationEdgeIds]);

  const openNodeVm = layout.nodes.find((node) => node.id === openNodeId)?.vm;

  const runCapability = useCallback(
    (vm: GraphNodeVM, capability: NodeCapability) => {
      switch (capability) {
        case 'inspect':
          setInspectText(`INSPECT · ${vm.label} · ${vm.kind} · ${vm.role}`);
          break;
        case 'set-as-target':
          onAction({ type: 'SET_TARGET', pokemonSlug: metaString(vm, 'pokemonSlug') });
          setOpenNodeId(null);
          break;
        case 'exclude-pokemon':
          onAction({ type: 'EXCLUDE_ENTITY', familyBaseSlug: metaString(vm, 'baseStageSlug') });
          setOpenNodeId(null);
          break;
        case 'include-pokemon':
          onAction({ type: 'INCLUDE_ENTITY', familyBaseSlug: metaString(vm, 'baseStageSlug') });
          setOpenNodeId(null);
          break;
      }
    },
    [onAction]
  );

  const layoutLabel = overview
    ? 'Layout: MEMORY overview'
    : focused && focus
      ? `Focus: ${focus.title}`
      : `Layout: ${intent} · ${direction === 'TB' ? 'Vertical tree' : 'Horizontal DAG'}`;
  const liveText = overview
    ? ''
    : focused && focus
      ? `Focused route ${focus.title}. Dimmed nodes are outside this route.`
      : activePathId === null
        ? 'No path selected'
        : `Active path ${activePathId}`;

  return (
    <section aria-label="Graph viewer" className="flex h-full min-h-[320px] flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="rounded-sm border border-scope-grid px-2 py-1 font-display text-[11px] font-bold tracking-[0.12em] text-scope-secondary uppercase">
          {layoutLabel}
        </span>
        <div role="group" aria-label="Graph viewport controls" className="flex gap-1">
          <button
            type="button"
            aria-label="Zoom in"
            className="min-h-11 min-w-11 rounded-sm border-2 border-scope-grid bg-scope-bg font-mono text-xs font-bold text-scope-text"
            onClick={() => void zoomIn()}
          >
            [ + ]
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            className="min-h-11 min-w-11 rounded-sm border-2 border-scope-grid bg-scope-bg font-mono text-xs font-bold text-scope-text"
            onClick={() => void zoomOut()}
          >
            [ - ]
          </button>
          <button
            type="button"
            aria-label="Fit graph to screen"
            className="min-h-11 min-w-11 rounded-sm border-2 border-scope-grid bg-scope-bg font-mono text-xs font-bold text-scope-text"
            onClick={() => void fitView({ padding: 0.1 })}
          >
            [ FIT ]
          </button>
          <button
            type="button"
            aria-label="Reset pan and zoom"
            className="min-h-11 min-w-11 rounded-sm border-2 border-scope-grid bg-scope-bg font-mono text-xs font-bold text-scope-text"
            onClick={() => void setViewport({ x: 0, y: 0, zoom: 1 })}
          >
            [ RESET ]
          </button>
        </div>
      </div>

      <div ref={canvasRef} className="scope-grid h-[320px] min-h-11 w-full border-2 border-scope-grid bg-scope-bg">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.1 }}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          minZoom={0.2}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Lines} gap={24} size={1} color={GRID_STROKE} />
          {openNodeVm ? (
            <NodeToolbar
              nodeId={openNodeVm.id}
              isVisible
              position={Position.Top}
              offset={8}
              role="menu"
              aria-label={`Capabilities for ${openNodeVm.label}`}
              className="nodrag flex flex-col gap-1 rounded-sm border-2 border-status-warn bg-chassis-surface p-2"
              onKeyDown={(event) => {
                if (event.key === 'Escape') setOpenNodeId(null);
              }}
            >
              {openNodeVm.capabilities.map((capability) => (
                <button
                  key={capability}
                  type="button"
                  role="menuitem"
                  aria-label={CAPABILITY_LABEL[capability]}
                  className="min-h-11 rounded-sm border border-scope-grid px-3 text-left font-mono text-xs text-scope-secondary hover:border-scope-text hover:text-scope-text"
                  onClick={() => runCapability(openNodeVm, capability)}
                >
                  {CAPABILITY_LABEL[capability]}
                </button>
              ))}
              {inspectText ? (
                <p role="status" aria-live="polite" className="font-mono text-[11px] text-scope-text">
                  {inspectText}
                </p>
              ) : null}
            </NodeToolbar>
          ) : null}
        </ReactFlow>
      </div>

      <p className="font-mono text-[11px] text-scope-secondary">
        {overview
          ? 'MEMORY overview: one node per Egg Group, one link per Egg Group pair sharing a breedable family. Not every Pokémon is drawn; run a query for routes.'
          : focused
            ? 'Solid green edges are route steps. Dashed edges labelled "member of" are overview associations from a Pokémon to its Egg Group. Nodes tagged CONTEXT are outside this route.'
            : 'Click a node or press Enter / Space to open its capabilities. Select a ranked card to highlight its route locally.'}
      </p>
      <span className="sr-only" aria-live="polite">
        {liveText}
      </span>
    </section>
  );
}

/** Non-WebGL Graph Viewer (M1.3): DOM/SVG only, wrapped in a React Flow provider. */
export function GraphViewer(props: GraphViewerProps) {
  return (
    <ReactFlowProvider>
      <GraphSceneViewer {...props} />
    </ReactFlowProvider>
  );
}
