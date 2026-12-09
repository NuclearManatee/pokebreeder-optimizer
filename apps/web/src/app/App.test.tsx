// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { App } from './App';

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('App integration smoke', () => {
  it('boots Eyes from the hero CTA and renders a solved graph plus result cards', async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);

    const hero = screen.getByRole('button', { name: '[ BOOT EYES + RUN SAMPLE CHAIN ]' });
    expect(hero).not.toBeNull();
    const bay = screen.getByRole('region', { name: /hardware module bay/i });
    expect(within(bay).getAllByRole('group')).toHaveLength(4);
    expect(container.querySelectorAll('button button')).toHaveLength(0);

    await user.click(hero);

    expect(await screen.findByText(/Full in Eyes \(\d+ ranked routes\)/)).not.toBeNull();
    expect(screen.getByRole('region', { name: 'Ranked results' })).not.toBeNull();
    expect(screen.getByRole('region', { name: 'Graph viewer' })).not.toBeNull();
    expect(screen.getAllByRole('group', { name: 'Ranked breeding routes' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: '[ BOOT EYES + RUN SAMPLE CHAIN ]' })).toBeNull();
    expect(container.querySelectorAll('button button')).toHaveLength(0);
  });

  it('runs a quick scenario and switches the EYES workspace to its result', async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);

    await user.click(screen.getByRole('button', { name: '[ ABSTAIN ]' }));

    expect(await screen.findByText(/STATIC REFUSAL/)).not.toBeNull();
    expect(container.querySelectorAll('button button')).toHaveLength(0);
  });

  it('opens Machine Settings from the settings strip', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: '[ CONFIGURE SETTINGS ]' }));

    const dialog = screen.getByRole('dialog', { name: /machine settings/i });
    expect(within(dialog).getByText('Local-Only & Storage')).not.toBeNull();
    await user.click(within(dialog).getByRole('button', { name: '[ CANCEL ]' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('honours ?diag=1 and ?safeguard=1 deep links on cold landing', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/?diag=1&safeguard=1');
    render(<App />);

    const dialog = screen.getByRole('dialog', { name: 'DIAG / STATE LAB' });
    // Device tier is hardware-derived; the URL flag drives the capability readout.
    const safeguardRow = within(dialog).getByText('SAFE_GUARD', { selector: 'dt' }).parentElement;
    expect(within(safeguardRow as HTMLElement).getByText('true')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: '[ CLOSE ]' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.location.search).not.toContain('diag=1');
  });
});
