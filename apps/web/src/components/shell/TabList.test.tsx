// @vitest-environment jsdom
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { DECK_TABS, DECK_TAB_LABELS, type DeckTab } from '../../app/tabs';
import { TabList } from './TabList';

function Harness({ initial = 'graph' }: { initial?: DeckTab }) {
  const [active, setActive] = useState<DeckTab>(initial);
  return (
    <div>
      <TabList
        tabs={DECK_TABS}
        labels={DECK_TAB_LABELS}
        active={active}
        onChange={setActive}
        idPrefix="deck"
        ariaLabel="Eyes surfaces"
      />
      <output data-testid="active">{active}</output>
    </div>
  );
}

function tab(name: string): HTMLElement {
  return screen.getByRole('tab', { name: `[ ${name} ]` });
}

describe('TabList', () => {
  it('exposes the WAI-ARIA tab contract with a single tabbable entry', () => {
    render(<Harness />);

    const list = screen.getByRole('tablist', { name: 'Eyes surfaces' });
    expect(list).not.toBeNull();
    expect(screen.getAllByRole('tab')).toHaveLength(DECK_TABS.length);

    for (const id of DECK_TABS) {
      const entry = tab(DECK_TAB_LABELS[id]);
      expect(entry.id).toBe(`deck-tab-${id}`);
      expect(entry.getAttribute('aria-controls')).toBe(`panel-${id}`);
    }
    expect(tab('GRAPH VIEW').getAttribute('aria-selected')).toBe('true');
    expect(tab('GRAPH VIEW').tabIndex).toBe(0);
    for (const name of ['GUIDED BREEDER', 'CYPHER CONSOLE']) {
      expect(tab(name).getAttribute('aria-selected')).toBe('false');
      expect(tab(name).tabIndex).toBe(-1);
    }
  });

  it('selects a tab on click', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(tab('CYPHER CONSOLE'));
    expect(screen.getByTestId('active').textContent).toBe('cypher');
    expect(tab('CYPHER CONSOLE').getAttribute('aria-selected')).toBe('true');
  });

  it('moves selection and focus with ArrowRight/ArrowLeft, wrapping at both ends', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.tab();
    expect(document.activeElement).toBe(tab('GRAPH VIEW'));

    await user.keyboard('{ArrowRight}');
    expect(screen.getByTestId('active').textContent).toBe('guided');
    expect(document.activeElement).toBe(tab('GUIDED BREEDER'));

    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(tab('CYPHER CONSOLE'));
    await user.keyboard('{ArrowRight}');
    expect(screen.getByTestId('active').textContent).toBe('graph');
    expect(document.activeElement).toBe(tab('GRAPH VIEW'));

    await user.keyboard('{ArrowLeft}');
    expect(screen.getByTestId('active').textContent).toBe('cypher');
    expect(document.activeElement).toBe(tab('CYPHER CONSOLE'));
  });

  it('jumps to the first/last tab on Home/End and ignores unknown keys', async () => {
    const user = userEvent.setup();
    render(<Harness initial="guided" />);

    await user.tab();
    await user.keyboard('{End}');
    expect(screen.getByTestId('active').textContent).toBe('cypher');
    expect(document.activeElement).toBe(tab('CYPHER CONSOLE'));

    await user.keyboard('x');
    expect(screen.getByTestId('active').textContent).toBe('cypher');

    await user.keyboard('{Home}');
    expect(screen.getByTestId('active').textContent).toBe('graph');
    expect(document.activeElement).toBe(tab('GRAPH VIEW'));
  });
});
