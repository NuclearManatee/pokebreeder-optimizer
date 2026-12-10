import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  NodeToolbar,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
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
import { layoutGraph, type LayoutNode } from '../../lib/graph-layout';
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

export interface GraphViewerProps {
  scene: GraphScene;
  intent: QueryIntent;
  paused?: boolean;
  activePathId: string | null;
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
  onAction,
}: GraphViewerProps) {
  const mobile = useMediaQuery(MOBILE_QUERY);
  const direction: 'LR' | 'TB' = intent === 'evolution_path' && mobile ? 'TB' : 'LR';
  const layout = useMemo(() => layoutGraph(scene, intent, { mobile }), [scene, intent, mobile]);

  const { zoomIn, zoomOut, fitView, setViewport } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const [openNodeId, setOpenNodeId] = useState<string | null>(null);
  const [inspectText, setInspectText] = useState<string | null>(null);

  const openNode = useCallback((nodeId: string) => {
    setOpenNodeId((current) => (current === nodeId ? null : nodeId));
    setInspectText(null);
  }, []);

  useEffect(() => {
    if (nodesInitialized) {
      void fitView({ padding: 0.1 });
    }
  }, [scene, nodesInitialized, fitView]);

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
        },
        focusable: false,
        draggable: false,
        selectable: false,
      })),
    [layout.nodes, openNode, direction, openNodeId]
  );

  const edges: Edge[] = useMemo(() => {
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
  }, [layout.edges, scene.paths, activePathId, paused]);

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

  return (
    <section aria-label="Graph viewer" className="flex h-full min-h-[320px] flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="rounded-sm border border-scope-grid px-2 py-1 font-display text-[11px] font-bold tracking-[0.12em] text-scope-secondary uppercase">
          Layout: {intent} · {direction === 'TB' ? 'Vertical tree' : 'Horizontal DAG'}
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

      <div className="scope-grid h-[320px] min-h-11 w-full border-2 border-scope-grid bg-scope-bg">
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
        Click a node or press Enter / Space to open its capabilities. Select a ranked card to
        highlight its route locally.
      </p>
      <span className="sr-only" aria-live="polite">
        {activePathId === null ? 'No path selected' : `Active path ${activePathId}`}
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
