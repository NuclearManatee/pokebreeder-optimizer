import { describe, expect, it } from 'vitest';

import {
  DECK_TABS,
  DECK_TAB_LABELS,
  MOBILE_TABS,
  MOBILE_TAB_LABELS,
  nextTabIndex,
} from './tabs';

describe('nextTabIndex', () => {
  it('wraps ArrowRight/ArrowDown and ArrowLeft/ArrowUp in both directions', () => {
    const length = DECK_TABS.length;
    expect(length).toBe(3);
    expect(nextTabIndex(length, 0, 'ArrowRight')).toBe(1);
    expect(nextTabIndex(length, length - 1, 'ArrowRight')).toBe(0);
    expect(nextTabIndex(length, 0, 'ArrowDown')).toBe(1);
    expect(nextTabIndex(length, 1, 'ArrowLeft')).toBe(0);
    expect(nextTabIndex(length, 0, 'ArrowLeft')).toBe(length - 1);
    expect(nextTabIndex(length, 0, 'ArrowUp')).toBe(length - 1);
  });

  it('jumps to the first or last tab on Home/End', () => {
    expect(nextTabIndex(DECK_TABS.length, 2, 'Home')).toBe(0);
    expect(nextTabIndex(DECK_TABS.length, 0, 'End')).toBe(2);
    expect(nextTabIndex(MOBILE_TABS.length, 1, 'End')).toBe(MOBILE_TABS.length - 1);
  });

  it('keeps the current index for unknown keys and degenerate lists', () => {
    for (const key of ['Enter', ' ', 'a', 'Tab', 'Escape']) {
      expect(nextTabIndex(3, 1, key)).toBe(1);
    }
    expect(nextTabIndex(0, 0, 'ArrowRight')).toBe(0);
    expect(nextTabIndex(1, 0, 'ArrowLeft')).toBe(0);
  });
});

describe('tab labels', () => {
  it('names every deck and mobile tab exactly once', () => {
    expect(DECK_TABS.map((tab) => DECK_TAB_LABELS[tab])).toEqual([
      'GRAPH VIEW',
      'GUIDED BREEDER',
      'CYPHER CONSOLE',
    ]);
    expect(MOBILE_TAB_LABELS.terminal).toBe('TERMINAL');
    expect(MOBILE_TABS.map((tab) => MOBILE_TAB_LABELS[tab])).toEqual([
      'TERMINAL',
      'GRAPH VIEW',
      'GUIDED BREEDER',
      'CYPHER CONSOLE',
    ]);
  });
});
