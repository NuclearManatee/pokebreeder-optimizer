import type { BreederQueryIR, GraphAction, GraphScene, SolveResponse } from '@pokebreeder/core';

type BooleanConstraintKey = keyof BreederQueryIR['overrides'];

const CONSTRAINT_CHIPS: ReadonlyArray<{
  key: BooleanConstraintKey;
  activeLabel: string;
  inactiveLabel: string;
}> = [
  { key: 'forbidTrade', activeLabel: 'Forbid Trade', inactiveLabel: 'Allow Trade' },
  { key: 'forbidEvoItems', activeLabel: 'Forbid Evo Items', inactiveLabel: 'Allow Evo Items' },
  { key: 'allowMirrorHerb', activeLabel: 'Allow Mirror Herb', inactiveLabel: 'Forbid Mirror Herb' },
  { key: 'allowDitto', activeLabel: 'Allow Ditto', inactiveLabel: 'Forbid Ditto' },
];

export interface EmptyStateProps {
  scene: GraphScene;
  query: BreederQueryIR;
  solve: Pick<SolveResponse, 'emptyReason'>;
  onAction(action: GraphAction): void;
  kind?: 'empty' | 'solved' | 'abstained' | 'error';
}

/**
 * Empty `[]` result: centered target node, `emptyReason`, and typed active
 * constraint chips. No pruned paths or edges are computed in v1.
 */
export function EmptyState({ scene, query, solve, onAction, kind = 'empty' }: EmptyStateProps) {
  if (kind !== 'empty') return null;

  const target = scene.nodes.find((node) => node.role === 'target') ?? scene.nodes[0];

  return (
    <section
      aria-label="Empty result"
      data-testid="empty-state"
      className="flex flex-col items-center gap-3 rounded-sm border-2 border-dashed border-status-warn bg-crt-bg p-4 text-crt-text"
    >
      <p role="status" aria-live="polite" data-testid="empty-reason" className="text-center font-mono text-sm">
        {solve.emptyReason ?? 'No routes satisfy the active constraints.'}
      </p>

      {target ? (
        <div
          data-testid="empty-target"
          className="flex min-h-[72px] min-w-[190px] flex-col justify-center rounded-sm border-2 border-dashed border-status-warn px-3 py-2 font-mono text-center shadow-cel-sm"
        >
          <span className="text-[13px] font-bold text-status-warn">{target.label}</span>
          {target.subtitle ? (
            <span className="text-[11px] text-crt-muted">{target.subtitle}</span>
          ) : null}
          <span className="text-[10px] tracking-[0.12em] text-crt-muted uppercase">Target · 0 routes</span>
        </div>
      ) : null}

      <div role="group" aria-label="Active constraint chips" className="flex flex-wrap justify-center gap-2">
        {CONSTRAINT_CHIPS.map(({ key, activeLabel, inactiveLabel }) => {
          const isOn = query.constraints[key] === true;
          const isOverride = key in query.overrides;
          const label = isOn ? activeLabel : inactiveLabel;
          return (
            <button
              key={key}
              type="button"
              data-constraint-key={key}
              aria-pressed={isOn}
              aria-label={`${isOn ? 'Remove' : 'Add'} ${label} constraint`}
              onClick={() => onAction({ type: 'TOGGLE_CONSTRAINT_TAG', constraintKey: key })}
              className={`min-h-11 rounded-sm border-2 px-3 font-mono text-xs font-bold ${
                isOverride
                  ? 'border-status-warn bg-status-warn text-ink-on-warn'
                  : 'border-crt-border bg-crt-bg text-crt-text'
              }`}
            >
              [ {isOn ? '×' : '+'} {label} ]
            </button>
          );
        })}

        {query.constraints.excludedFamilies.map((slug) => (
          <button
            key={slug}
            type="button"
            data-constraint-key="excludedFamilies"
            aria-label={`Include excluded family ${slug}`}
            onClick={() => onAction({ type: 'INCLUDE_ENTITY', familyBaseSlug: slug })}
            className="min-h-11 rounded-sm border-2 border-crt-border bg-crt-bg px-3 font-mono text-xs font-bold text-crt-text"
          >
            [ × Exclude: {slug} ]
          </button>
        ))}
      </div>
    </section>
  );
}
