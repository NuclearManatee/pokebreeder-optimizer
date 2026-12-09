// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { BRANDING } from '../../config/branding';
import { HeaderBar } from './HeaderBar';

function renderBar(
  overrides: Partial<ComponentProps<typeof HeaderBar>> = {}
): {
  container: HTMLElement;
  onToggleReducedMotion: ReturnType<typeof vi.fn>;
  onOpenDiag: ReturnType<typeof vi.fn>;
} {
  const onToggleReducedMotion = vi.fn();
  const onOpenDiag = vi.fn();
  const { container } = render(
    <HeaderBar
      storageMode="ram"
      reducedMotion={false}
      onToggleReducedMotion={onToggleReducedMotion}
      onOpenDiag={onOpenDiag}
      {...overrides}
    />
  );
  return { container, onToggleReducedMotion, onOpenDiag };
}

describe('HeaderBar', () => {
  it('renders the unit nameplate and the correct storage badge for each mode', () => {
    const { container } = renderBar();
    const header = container.querySelector('header');
    expect(header).not.toBeNull();
    expect(screen.getByText(BRANDING.unitName)).not.toBeNull();
    expect(screen.getByRole('heading', { name: BRANDING.title })).not.toBeNull();

    const badge = screen.getByRole('button', { name: BRANDING.storage.ram });
    expect(badge.getAttribute('title')).toBe(BRANDING.storage.ramTooltip);
    expect(screen.queryByRole('button', { name: BRANDING.storage.opfs })).toBeNull();
  });

  it('shows the persistent-storage badge and tooltip in OPFS mode', () => {
    renderBar({ storageMode: 'opfs' });
    expect(screen.getByRole('button', { name: BRANDING.storage.opfs }).getAttribute('title')).toBe(
      BRANDING.storage.opfsTooltip
    );
  });

  it('mirrors the reduced-motion state in aria-pressed and label, and toggles it', async () => {
    const user = userEvent.setup();
    const { onToggleReducedMotion } = renderBar();
    const toggle = screen.getByRole('button', { name: '[ REDUCED MOTION: OFF ]' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    await user.click(toggle);
    expect(onToggleReducedMotion).toHaveBeenCalledTimes(1);
  });

  it('marks reduced motion pressed when enabled', () => {
    renderBar({ reducedMotion: true });
    const toggle = screen.getByRole('button', { name: '[ REDUCED MOTION: ON ]' });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });

  it('opens Diag from the [ DIAG ] button and from the storage badge', async () => {
    const user = userEvent.setup();
    const { onOpenDiag } = renderBar();

    await user.click(screen.getByRole('button', { name: '[ DIAG ]' }));
    await user.click(screen.getByRole('button', { name: BRANDING.storage.ram }));
    expect(onOpenDiag).toHaveBeenCalledTimes(2);
  });
});
