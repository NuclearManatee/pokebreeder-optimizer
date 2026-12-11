// @vitest-environment jsdom
import { render, screen, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphNodeVM, GraphPathVM, GraphScene } from '@pokebreeder/core';

import { buildMemoryOverview } from '../../engine/memory-overview';
import { buildGraphDrilldown, type GraphDrilldown } from '../../lib/graph-drilldown';
import { GraphViewer, type GraphFocus, type GraphViewerProps } from './GraphViewer';

const rf = vi.hoisted(() => ({
  fitView: vi.fn(async () => true),
  zoomIn: vi.fn(),
  zoomOut: vi.fn(),
  setViewport: vi.fn(),
  initialized: true,
}));

vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>();
  return {
    ...actual,
    useReactFlow: () => ({ fitView: rf.fitView, zoomIn: rf.zoomIn, zoomOut: rf.zoomOut, setViewport: rf.setViewport }),
    useStore: () => rf.initialized,
  };
});

const OVERVIEW = buildMemoryOverview(
  [
    { slug: 'monster', name: 'Monster' },
    { slug: 'water1', name: 'Water 1' },
    { slug: 'field', name: 'Field' },
  ],
  [{ a: 'monster', b: 'water1', families: 1 }],
  [
    { family: 'bridge-base', slug: 'monster' },
    { family: 'bridge-base', slug: 'water1' },
  ]
);

function routeScene(): GraphScene {
  const bridge: GraphNodeVM = {
    id: 'poke:bridge',
    kind: 'pokemon',
    label: 'Bridge',
    role: 'bridge',
    capabilities: ['inspect', 'set-as-target', 'exclude-pokemon'],
    meta: { baseStageSlug: 'bridge-base', pokemonSlug: 'bridge' },
  };
  const alt: GraphNodeVM = {
    id: 'poke:alt',
    kind: 'pokemon',
    label: 'Alternate',
    role: 'intermediate',
    capabilities: ['inspect'],
    meta: { baseStageSlug: 'alt-base', pokemonSlug: 'alt' },
  };
  const paths: GraphPathVM[] = [
    {
      id: 'path-1',
      rank: 1,
      title: 'Bridge route',
      nodeIds: ['eg:monster', 'poke:bridge', 'eg:water1'],
      edgeIds: ['eg:monster->poke:bridge:Egg Group A', 'poke:bridge->eg:water1:Egg Group B'],
    },
    { id: 'path-2', rank: 2, title: 'Alternate route', nodeIds: ['poke:alt'], edgeIds: [] },
  ];
  return {
    nodes: [
      { id: 'eg:monster', kind: 'egg_group', label: 'Monster', role: 'context', capabilities: ['inspect'] },
      { id: 'eg:water1', kind: 'egg_group', label: 'Water 1', role: 'context', capabilities: ['inspect'] },
      bridge,
      alt,
    ],
    edges: [
      { id: 'eg:monster->poke:bridge:Egg Group A', source: 'eg:monster', target: 'poke:bridge', label: 'Egg Group A', role: 'active_path' },
      { id: 'poke:bridge->eg:water1:Egg Group B', source: 'poke:bridge', target: 'eg:water1', label: 'Egg Group B', role: 'active_path' },
    ],
    paths,
    activePathId: 'path-1',
  };
}

function drillFor(activePathId: string): GraphDrilldown {
  const drill = buildGraphDrilldown(OVERVIEW, routeScene(), activePathId);
  if (!drill) throw new Error('expected a drill-down');
  return drill;
}

function focusFrom(drill: GraphDrilldown, requestId: number): GraphFocus {
  return { ...drill.focus, requestId };
}

function viewerProps(drill: GraphDrilldown, focus: GraphFocus | null, extra: Partial<GraphViewerProps> = {}): GraphViewerProps {
  return {
    scene: drill.scene,
    intent: 'breeding_plan',
    activePathId: drill.focus.pathId,
    focus,
    onSelectPath: () => {},
    onAction: () => {},
    ...extra,
  };
}

let resizeCallbacks: ResizeObserverCallback[] = [];

class CapturingResizeObserver {
  constructor(callback: ResizeObserverCallback) {
    resizeCallbacks.push(callback);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function setCanvasWidth(width: number): void {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(width);
}

describe('GraphViewer · drill-down focus', () => {
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    rf.fitView.mockClear();
    rf.initialized = true;
    resizeCallbacks = [];
    globalThis.ResizeObserver = CapturingResizeObserver as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it('names the focused route, dims nodes outside it with a text tag, and announces the focus once', () => {
    const drill = drillFor('path-1');
    render(<GraphViewer {...viewerProps(drill, focusFrom(drill, 7))} />);

    expect(screen.getByText('Focus: Bridge route')).toBeTruthy();
    expect(screen.getByText('Focused route Bridge route. Dimmed nodes are outside this route.')).toBeTruthy();
    // Alternate Pokémon and Field are outside the focused route.
    expect(screen.getAllByText('Context')).toHaveLength(2);
    expect(screen.getByLabelText(/^Alternate\. pokemon node/).getAttribute('aria-label')).toContain(
      'Outside the focused route.'
    );
    expect(screen.getByLabelText(/^Bridge\. pokemon node/).getAttribute('aria-label')).not.toContain(
      'Outside the focused route.'
    );
  });

  it('explains route steps and "member of" association connectors in text, not by colour alone', () => {
    const drill = drillFor('path-1');
    render(<GraphViewer {...viewerProps(drill, focusFrom(drill, 7))} />);

    expect(screen.getByText(/Solid green edges are route steps/)).toBeTruthy();
    expect(screen.getByText(/Dashed edges labelled "member of"/)).toBeTruthy();
  });

  it('fits the focused subset over 450 ms, and sets the viewport instantly under reduced motion', async () => {
    setCanvasWidth(800);
    const drill = drillFor('path-1');
    const { rerender } = render(<GraphViewer {...viewerProps(drill, focusFrom(drill, 7))} />);
    await act(async () => {});

    expect(rf.fitView).toHaveBeenLastCalledWith(
      expect.objectContaining({
        nodes: drill.focus.pathNodeIds.map((id) => ({ id })),
        duration: 450,
        maxZoom: 2,
      })
    );

    rf.fitView.mockClear();
    rerender(<GraphViewer {...viewerProps(drill, focusFrom(drill, 8), { reducedMotion: true })} />);
    await act(async () => {});
    expect(rf.fitView).toHaveBeenLastCalledWith(expect.objectContaining({ duration: 0 }));
  });

  it('does not change the focused nodes when reduced motion is on', async () => {
    setCanvasWidth(800);
    const drill = drillFor('path-1');
    render(<GraphViewer {...viewerProps(drill, focusFrom(drill, 7), { reducedMotion: true })} />);
    await act(async () => {});

    expect(rf.fitView).toHaveBeenLastCalledWith(
      expect.objectContaining({ nodes: drill.focus.pathNodeIds.map((id) => ({ id })) })
    );
    expect(screen.getAllByText('Context')).toHaveLength(2);
  });

  it('defers the focus fit while hidden and applies the latest request once the canvas has width', async () => {
    setCanvasWidth(0);
    const first = drillFor('path-1');
    const second = drillFor('path-2');
    const { rerender } = render(<GraphViewer {...viewerProps(first, focusFrom(first, 7))} />);
    await act(async () => {});
    expect(rf.fitView).not.toHaveBeenCalled();

    rerender(<GraphViewer {...viewerProps(second, focusFrom(second, 8))} />);
    await act(async () => {});
    expect(rf.fitView).not.toHaveBeenCalled();

    setCanvasWidth(800);
    await act(async () => {
      for (const callback of resizeCallbacks) callback([], {} as ResizeObserver);
    });
    expect(rf.fitView).toHaveBeenCalledTimes(1);
    expect(rf.fitView).toHaveBeenLastCalledWith(
      expect.objectContaining({ nodes: second.focus.pathNodeIds.map((id) => ({ id })) })
    );
  });

  it('keeps the unfocused overview as a context layer with no focus styling', () => {
    render(
      <GraphViewer
        scene={drillFor('path-1').scene}
        intent="breeding_plan"
        mode="overview"
        activePathId={null}
        onSelectPath={() => {}}
        onAction={() => {}}
      />
    );
    expect(screen.queryAllByText('Context')).toHaveLength(0);
    expect(screen.getByText('Layout: MEMORY overview')).toBeTruthy();
  });
});
