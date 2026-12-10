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
  onOpenDiag: ReturnType<typeof vi.fn>;
} {
  const onOpenDiag = vi.fn();
  const { container } = render(<HeaderBar onOpenDiag={onOpenDiag} {...overrides} />);
  return { container, onOpenDiag };
}

describe('HeaderBar', () => {
  it('renders the app nameplate and one information button', () => {
    const { container } = renderBar();
    expect(container.querySelector('header')).not.toBeNull();
    expect(screen.getByRole('heading', { name: BRANDING.title })).not.toBeNull();
    expect(screen.getByText(BRANDING.subtitle)).not.toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Information and diagnostics' }).textContent).toBe('[i]');
  });

  it('opens information and diagnostics from the [i] button', async () => {
    const user = userEvent.setup();
    const { onOpenDiag } = renderBar();

    await user.click(screen.getByRole('button', { name: 'Information and diagnostics' }));
    expect(onOpenDiag).toHaveBeenCalledTimes(1);
  });
});
