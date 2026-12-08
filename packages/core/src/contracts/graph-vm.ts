import type { BreederQueryIR } from './query-ir.js';

export type NodeVisualRole =
  | 'target'
  | 'donor'
  | 'bridge'
  | 'intermediate'
  | 'excluded'
  | 'context';

export type EdgeVisualRole = 'active_path' | 'alternative_path' | 'context';

export type NodeCapability =
  | 'inspect'
  | 'set-as-target'
  | 'exclude-pokemon'
  | 'include-pokemon';

export interface GraphNodeBadge {
  text: string;
  tone: 'neutral' | 'accent' | 'warn' | 'blocked';
}

export interface GraphNodeVM {
  id: string;
  kind: 'pokemon' | 'egg_group' | 'move' | 'ability' | 'nature';
  label: string;
  subtitle?: string;
  role: NodeVisualRole;
  badges?: GraphNodeBadge[];
  capabilities: NodeCapability[];
  meta?: Record<string, string | number | boolean>;
}

export interface GraphEdgeVM {
  id: string;
  source: string;
  target: string;
  label: string;
  role: EdgeVisualRole;
  constraintTag?: string; // e.g. "trade", "evo_items"
}

export interface GraphPathVM {
  id: string;
  rank: number;
  title: string;
  nodeIds: string[];
  edgeIds: string[];
}

export interface GraphScene {
  nodes: GraphNodeVM[];
  edges: GraphEdgeVM[];
  paths: GraphPathVM[];
  activePathId: string | null;
}

export type GraphAction =
  | { type: 'SELECT_PATH'; pathId: string }
  | { type: 'INSPECT'; nodeId: string }
  | { type: 'EXCLUDE_ENTITY'; familyBaseSlug: string }
  | { type: 'INCLUDE_ENTITY'; familyBaseSlug: string }
  | { type: 'SET_TARGET'; pokemonSlug: string }
  | { type: 'TOGGLE_CONSTRAINT_TAG'; constraintKey: keyof BreederQueryIR['overrides'] };

export interface ResultCard {
  id: string;
  rank: number;                       // 1-based rank matching SolveResponse.solutions index
  pathId: string;                     // links directly to GraphPathVM.id
  isTop1: boolean;                    // true iff rank === 1 (matches Brain K = 1 payload)
  title: string;                      // e.g. "Horsea -> Squirtle"
  subtitle?: string;                  // e.g. "1 hop · Water 1 · Level-Up (Lv. 30)"
  badges: GraphNodeBadge[];
  steps: string[];                    // ordered action-oriented breeding/evolution steps
  notes: string[];                    // domain NOTES (HA 60%, Everstone, Light Ball, hatch cycles)
}
