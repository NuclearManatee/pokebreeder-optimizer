// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { BreederQueryIR, GraphAction, GraphScene } from '@pokebreeder/core';
import { EmptyState } from './EmptyState';

function query(overrides: Partial<BreederQueryIR['overrides']> = {}): BreederQueryIR {
  return {
    schemaVersion: 'ir-v1',
    intent: 'breeding_plan',
    entities: { targetPokemon: 'squirtle' },
    constraints: {
      allowMirrorHerb: false,
      allowDitto: true,
      forbidTrade: true,
      forbidEvoItems: false,
      maxHops: 3,
      excludedFamilies: ['eevee'],
    },
    overrides,
  };
}

function scene(): GraphScene {
  return {
    nodes: [
      {
        id: 'poke:squirtle',
        kind: 'pokemon',
        label: 'Squirtle',
        subtitle: 'Active constraints yielded 0 routes',
        role: 'target',
        capabilities: ['inspect'],
      },
    ],
    // Even a scene with stale edges must not produce pruned edge visuals in v1.
    edges: [{ id: 'stale', source: 'poke:squirtle', target: 'poke:squirtle', label: 'stale', role: 'alternative_path' }],
    paths: [{ id: 'stale-path', rank: 1, title: 'stale', nodeIds: [], edgeIds: ['stale'] }],
    activePathId: null,
  };
}

const emptyReason = 'No compatible donor can pass Dragon Dance under the active constraints.';

function setup(activeQuery = query({ forbidTrade: true })) {
  const onAction = vi.fn<(action: GraphAction) => void>();
  const view = render(
    <EmptyState scene={scene()} query={activeQuery} solve={{ emptyReason }} onAction={onAction} />
  );
  return { onAction, ...view };
}

describe('EmptyState', () => {
  it('renders the amber-dashed target node and the solve.emptyReason', () => {
    setup();
    expect(screen.getByTestId('empty-reason').textContent).toBe(emptyReason);
    const target = screen.getByTestId('empty-target');
    expect(target.textContent).toContain('Squirtle');
    expect(target.className).toContain('border-dashed');
    expect(target.className).toContain('border-status-warn');
  });

  it('renders no edges or pruned paths', () => {
    const { container } = setup();
    expect(container.querySelectorAll('svg')).toHaveLength(0);
    expect(container.querySelectorAll('[data-graph-edge]')).toHaveLength(0);
    expect(screen.queryByText(/stale/)).toBeNull();
  });

  it('toggles an "on" boolean constraint with the exact GraphAction', () => {
    const { onAction } = setup();
    const chip = screen.getByRole('button', { name: 'Remove Forbid Trade constraint' });
    expect(chip.textContent).toContain('× Forbid Trade');
    fireEvent.click(chip);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith({
      type: 'TOGGLE_CONSTRAINT_TAG',
      constraintKey: 'forbidTrade',
    });
  });

  it('offers an "+" allow chip for an off boolean constraint', () => {
    const { onAction } = setup();
    const chip = screen.getByRole('button', { name: 'Add Forbid Mirror Herb constraint' });
    expect(chip.textContent).toContain('+ Forbid Mirror Herb');
    fireEvent.click(chip);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith({
      type: 'TOGGLE_CONSTRAINT_TAG',
      constraintKey: 'allowMirrorHerb',
    });
  });

  it('uses distinct active/inactive labels for the Ditto and Mirror Herb chips', () => {
    const { container } = setup();
    const mirrorOff = container.querySelector(
      '[data-constraint-key="allowMirrorHerb"]'
    ) as HTMLElement;
    const dittoOn = container.querySelector('[data-constraint-key="allowDitto"]') as HTMLElement;
    expect(mirrorOff.textContent).toContain('Forbid Mirror Herb');
    expect(dittoOn.textContent).toContain('Allow Ditto');

    // Same chips with the opposite polarity must render a different label,
    // so the toggled state is never ambiguous.
    const base = query();
    const flipped = {
      ...base,
      constraints: { ...base.constraints, allowMirrorHerb: true, allowDitto: false },
    };
    const { container: flippedContainer } = setup(flipped);
    const mirrorOn = flippedContainer.querySelector(
      '[data-constraint-key="allowMirrorHerb"]'
    ) as HTMLElement;
    const dittoOff = flippedContainer.querySelector(
      '[data-constraint-key="allowDitto"]'
    ) as HTMLElement;
    expect(mirrorOn.textContent).toContain('Allow Mirror Herb');
    expect(dittoOff.textContent).toContain('Forbid Ditto');
    expect(mirrorOn.getAttribute('aria-pressed')).toBe('true');
    expect(dittoOff.getAttribute('aria-pressed')).toBe('false');
  });

  it('includes an excluded family through INCLUDE_ENTITY', () => {
    const { onAction } = setup();
    const chip = screen.getByRole('button', { name: 'Include excluded family eevee' });
    expect(chip.textContent).toContain('× Exclude: eevee');
    fireEvent.click(chip);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith({
      type: 'INCLUDE_ENTITY',
      familyBaseSlug: 'eevee',
    });
  });

  it('marks override chips as turn overrides without parsing any DSL', () => {
    const { container } = setup(query({ forbidTrade: true }));
    const chip = container.querySelector('[data-constraint-key="forbidTrade"]');
    expect(chip?.getAttribute('aria-pressed')).toBe('true');
    expect(chip?.className).toContain('border-status-warn');
  });

  it('renders nothing for a non-empty turn kind', () => {
    const { container } = render(
      <EmptyState
        scene={scene()}
        query={query()}
        solve={{ emptyReason }}
        onAction={vi.fn()}
        kind="solved"
      />
    );
    expect(container.firstChild).toBeNull();
  });
});
