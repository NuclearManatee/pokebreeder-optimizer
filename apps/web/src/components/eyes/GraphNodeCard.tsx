import type { Node, NodeProps } from '@xyflow/react';
import { Handle, Position } from '@xyflow/react';
import type { GraphNodeBadge, GraphNodeVM } from '@pokebreeder/core';

export interface GraphNodeCardData extends Record<string, unknown> {
  vm: GraphNodeVM;
  onOpen: (nodeId: string) => void;
  direction: 'LR' | 'TB';
  isOpen?: boolean;
  /** Outside the focused route: drawn as context, marked by a dashed border and a text tag. */
  dimmed?: boolean;
}

export type GraphNodeCardNode = Node<GraphNodeCardData, 'graphNode'>;

const ROLE_CLASS: Record<GraphNodeVM['role'], string> = {
  target: 'border-2 border-scope-secondary outline-2 outline-scope-text outline-offset-2',
  donor: 'border-2 border-deck-cyan',
  bridge: 'border-2 border-status-warn',
  intermediate: 'border-2 border-ink-muted',
  context: 'border-2 border-scope-grid',
  excluded: 'border-2 border-dashed border-status-error',
};

const TONE_CLASS: Record<GraphNodeBadge['tone'], string> = {
  neutral: 'border-ink-muted text-ink-muted',
  accent: 'border-scope-text text-scope-text',
  warn: 'border-status-warn text-status-warn',
  blocked: 'border-status-error text-status-error',
};

/**
 * Typographic/geometric React Flow node. No sprites, images, audio or flavor
 * text: only the semantic fields carried by `GraphNodeVM`.
 */
export function GraphNodeCard({ data }: NodeProps<GraphNodeCardNode>) {
  const { vm, onOpen, direction, isOpen, dimmed } = data;
  const sourcePosition = direction === 'TB' ? Position.Bottom : Position.Right;
  const targetPosition = direction === 'TB' ? Position.Top : Position.Left;
  const contextSuffix = dimmed === true ? ' Outside the focused route.' : '';

  return (
    <div
      className={`nodrag flex min-h-[72px] w-[190px] cursor-pointer flex-col justify-center gap-1 bg-scope-bg px-3 py-2 font-mono text-left shadow-cel-sm ${ROLE_CLASS[vm.role]} ${dimmed === true ? 'border-dashed' : ''} ${isOpen === true ? 'ring-2 ring-status-warn' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`${vm.label}. ${vm.kind} node, role ${vm.role}. Press Enter or Space for capabilities.${contextSuffix}`}
      aria-expanded={isOpen === true}
      onClick={() => onOpen(vm.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen(vm.id);
        }
      }}
    >
      <Handle type="target" position={targetPosition} className="!h-2 !w-2 !bg-scope-text" />
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-bold text-scope-text">{vm.label}</span>
        {dimmed === true ? (
          <span className="shrink-0 rounded-sm border border-scope-secondary px-1 text-[9px] font-bold tracking-[0.08em] text-scope-secondary uppercase">
            Context
          </span>
        ) : null}
      </span>
      {vm.subtitle ? (
        <span className="text-[11px] leading-tight text-scope-secondary">{vm.subtitle}</span>
      ) : null}
      {vm.badges && vm.badges.length > 0 ? (
        <span className="flex flex-wrap gap-1" role="list" aria-label="Node badges">
          {vm.badges.map((badge, index) => (
            <span
              key={`${badge.text}-${index}`}
              role="listitem"
              className={`rounded-sm border px-1 text-[10px] font-bold ${TONE_CLASS[badge.tone]}`}
            >
              {badge.text}
            </span>
          ))}
        </span>
      ) : null}
      <Handle type="source" position={sourcePosition} className="!h-2 !w-2 !bg-scope-text" />
    </div>
  );
}
