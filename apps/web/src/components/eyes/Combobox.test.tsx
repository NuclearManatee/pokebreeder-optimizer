// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  MockBreederEngine,
  type BreederEnginePort,
  type CatalogItem,
  type CatalogKind,
} from '@pokebreeder/core';
import { Combobox } from './Combobox';

function renderCombobox(overrides: Partial<Parameters<typeof Combobox>[0]> = {}) {
  const onSelect = vi.fn();
  const engine = new MockBreederEngine();
  const props: Parameters<typeof Combobox>[0] = {
    id: 'test-combobox',
    label: 'Target Pokémon',
    labelId: 'test-combobox-label',
    descriptionId: 'test-combobox-description',
    kind: 'pokemon',
    value: undefined,
    engine,
    onSelect,
    ...overrides,
  };
  const view = render(
    <>
      <label id={props.labelId} htmlFor={props.id}>
        {props.label}
      </label>
      <p id={props.descriptionId}>Pick a species.</p>
      <Combobox {...props} />
    </>
  );
  return { ...view, onSelect, engine };
}

function makeItem(id: string, label: string, tags: string[] = []): CatalogItem {
  return { id, label, kind: 'pokemon', tags };
}

function deferredEngine() {
  const pending: Array<{ query: string; resolve: (items: CatalogItem[]) => void }> = [];
  const searchCatalog = vi.fn(
    (_kind: CatalogKind, query: string) =>
      new Promise<CatalogItem[]>((resolve) => {
        pending.push({ query, resolve });
      })
  );
  return {
    engine: { searchCatalog } as Pick<BreederEnginePort, 'searchCatalog'>,
    pending,
  };
}

describe('Combobox', () => {
  it('exposes the ARIA 1.2 combobox pattern and opens a listbox with at most 8 ranked options', async () => {
    const user = userEvent.setup();
    renderCombobox();

    const input = screen.getByRole('combobox');
    expect(input.getAttribute('aria-autocomplete')).toBe('list');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.getAttribute('aria-haspopup')).toBe('listbox');

    await user.type(input, 'a');

    await waitFor(() => expect(screen.getByRole('listbox')).not.toBeNull());
    expect(input.getAttribute('aria-expanded')).toBe('true');

    const listbox = screen.getByRole('listbox');
    expect(input.getAttribute('aria-controls')).toBe(listbox.id);

    const options = screen.getAllByRole('option');
    expect(options.length).toBeGreaterThan(0);
    expect(options.length).toBeLessThanOrEqual(8);
  });

  it('navigates with ArrowDown and commits the active option with Enter', async () => {
    const user = userEvent.setup();
    const { onSelect } = renderCombobox();

    const input = screen.getByRole('combobox');
    await user.type(input, 'squirtle');

    const option = await screen.findByRole('option', { name: /^squirtle/i });
    expect(option.getAttribute('aria-selected')).toBe('false');

    await user.keyboard('{ArrowDown}');
    expect(option.getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(option.id);

    await user.keyboard('{Enter}');

    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'squirtle' }));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect((input as HTMLInputElement).value).toBe('Squirtle');
  });

  it('closes on Escape without clearing the committed value', async () => {
    const user = userEvent.setup();
    const { onSelect } = renderCombobox({ value: 'squirtle' });

    const input = screen.getByRole('combobox');
    await waitFor(() => expect((input as HTMLInputElement).value).toBe('Squirtle'));

    await user.click(input);
    await waitFor(() => expect(screen.getByRole('listbox')).not.toBeNull());

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('listbox')).toBeNull();
    expect((input as HTMLInputElement).value).toBe('Squirtle');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('renders a compact secondary tag pill on option rows', async () => {
    const user = userEvent.setup();
    renderCombobox();

    const input = screen.getByRole('combobox');
    await user.type(input, 'vulpix');

    const alolanOption = await screen.findByRole('option', { name: /alolan vulpix/i });
    expect(within(alolanOption).getByText('Regional · Everstone')).not.toBeNull();
  });

  it('ignores stale catalog responses when the query changes quickly', async () => {
    const { engine, pending } = deferredEngine();
    renderCombobox({ engine });

    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    await waitFor(() => expect(pending.length).toBe(1));

    fireEvent.change(input, { target: { value: 'sq' } });
    await waitFor(() => expect(pending.length).toBe(2));

    const fresh = makeItem('squirtle', 'Squirtle');
    const stale = makeItem('abomasnow', 'Abomasnow');

    await act(async () => {
      pending[1]?.resolve([fresh]);
    });
    expect(await screen.findByRole('option', { name: /squirtle/i })).not.toBeNull();

    await act(async () => {
      pending[0]?.resolve([stale]);
    });
    expect(screen.queryByRole('option', { name: /abomasnow/i })).toBeNull();
    expect(screen.getByRole('option', { name: /squirtle/i })).not.toBeNull();
  });
});
