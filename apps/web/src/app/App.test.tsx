// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { App } from './App';

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('App integration smoke', () => {
  it('loads MEMORY only from its Service Manual, without running a solve or any CLI upload control', async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);

    expect(screen.queryByRole('button', { name: '[ upload memory ]' })).toBeNull();
    const bay = screen.getByRole('region', { name: 'Active Modules' });
    expect(within(bay).getAllByRole('group')).toHaveLength(4);
    expect(container.querySelectorAll('button button')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Open Service Manual for MEMORY Breeder ROM · EJECTED' }));
    await user.click(screen.getByRole('button', { name: '[ LOAD MEMORY ]' }));

    // Boot-only: MEMORY goes ONLINE, no sample chain, no GUI result.
    expect(screen.getByTestId('mem-a-status').textContent).toBe('MEMORY ONLINE');
    expect(screen.queryByText(/Full in Eyes \(\d+ ranked routes\)/)).toBeNull();
    expect(screen.queryByText(/upload memory/i)).toBeNull();
    expect(container.querySelectorAll('button button')).toHaveLength(0);
  });

  it('shows the Examples area only after MEMORY is ready, with examples and nothing else', async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(screen.queryByRole('region', { name: 'Examples' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Open Service Manual for MEMORY Breeder ROM · EJECTED' }));
    await user.click(screen.getByRole('button', { name: '[ LOAD MEMORY ]' }));

    const examples = screen.getByRole('region', { name: 'Examples' });
    expect(within(examples).getAllByRole('button')).toHaveLength(4);
    expect(within(examples).queryByText(/upload|Activate Brain/i)).toBeNull();
  });

  it('focuses a solved route on the MEMORY overview and [ OVERVIEW ] returns to it without clearing the results', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Open Service Manual for MEMORY Breeder ROM · EJECTED' }));
    await user.click(screen.getByRole('button', { name: '[ LOAD MEMORY ]' }));
    const examples = screen.getByRole('region', { name: 'Examples' });
    await user.click(within(examples).getAllByRole('button')[0]!);

    expect(await screen.findByText(/Focused route:/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '[ OVERVIEW ]' }));

    expect(screen.queryByText(/Focused route:/)).toBeNull();
    expect(screen.getByText(/MEMORY overview\. Select a ranked route card/)).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Graph viewer' })).toBeTruthy();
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

  it('flows settings and chat in the left column, modules and GUI in the right on desktop', () => {
    render(<App />);
    const main = document.getElementById('main-workbench');
    expect(main?.className).toContain('lg:flex-row');
    // Independent columns (masonry-style) so CLI and GUI never share a row height.
    expect(main?.className).toContain('lg:items-start');

    const settings = document.getElementById('panel-settings');
    const terminal = document.getElementById('panel-terminal');
    const modules = document.getElementById('panel-modules');
    const gui = document.getElementById('panel-gui');

    expect(settings?.parentElement).toBe(terminal?.parentElement);
    expect(modules?.parentElement).toBe(gui?.parentElement);
    expect(settings?.parentElement).not.toBe(modules?.parentElement);
  });

  it('opens the header information dialog with storage details, reduced motion and diagnostics', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Information and diagnostics' }));
    const dialog = screen.getByRole('dialog', { name: 'DIAG / STATE LAB' });
    expect(within(dialog).getByText(/No persistent store is active in this build/)).not.toBeNull();
    expect(within(dialog).getByText('Storage mode')).not.toBeNull();
    expect(within(dialog).getByText('Build')).not.toBeNull();

    const motionToggle = within(dialog).getByRole('button', { name: '[ REDUCED MOTION: OFF ]' });
    await user.click(motionToggle);
    expect(motionToggle.getAttribute('aria-pressed')).toBe('true');
  });

  it('presents the mobile surfaces in settings, modules, CLI, GUI order', async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === '(max-width: 767px)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    const user = userEvent.setup();

    try {
      render(<App />);
      const tabs = screen.getAllByRole('tab').filter((tab) => tab.id.startsWith('mobile-tab-'));
      expect(tabs.map((tab) => tab.textContent?.replace(/[\[\]]/g, '').trim())).toEqual([
        'SETTINGS',
        'MODULES',
        'CLI',
        'GUI',
      ]);
      expect(document.getElementById('panel-settings')?.className).not.toContain('hidden');

      expect(document.getElementById('panel-settings')?.className).toContain('order-1');
      expect(document.getElementById('panel-modules')?.className).toContain('order-2');
      expect(document.getElementById('panel-terminal')?.className).toContain('order-3');
      expect(document.getElementById('panel-gui')?.className).toContain('order-4');
      expect(document.getElementById('panel-settings')?.parentElement?.className).toContain('contents');
      expect(document.getElementById('panel-modules')?.parentElement?.className).toContain('contents');

      const panels: Array<[string, string]> = [
        ['MODULES', 'panel-modules'],
        ['CLI', 'panel-terminal'],
        ['GUI', 'panel-gui'],
      ];
      for (const [label, panelId] of panels) {
        await user.click(screen.getByRole('tab', { name: `[ ${label} ]` }));
        expect(document.getElementById(panelId)?.className).not.toContain('hidden');
      }
    } finally {
      window.matchMedia = originalMatchMedia;
    }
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
