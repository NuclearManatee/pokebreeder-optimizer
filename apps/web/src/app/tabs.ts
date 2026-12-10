export const DECK_TABS = ['graph', 'guided', 'cypher'] as const;
export type DeckTab = (typeof DECK_TABS)[number];

export const MOBILE_TABS = ['settings', 'modules', 'terminal', 'gui'] as const;
export type MobileTab = (typeof MOBILE_TABS)[number];

export const DECK_TAB_LABELS: Record<DeckTab, string> = {
  graph: 'GRAPH VIEW',
  guided: 'GUIDED BREEDER',
  cypher: 'CYPHER CONSOLE',
};

export const MOBILE_TAB_LABELS: Record<MobileTab, string> = {
  settings: 'SETTINGS',
  modules: 'MODULES',
  terminal: 'CLI',
  gui: 'GUI',
};

/** Roving-tabindex helper shared by both tablists (ArrowLeft/Right/Home/End). */
export function nextTabIndex(length: number, current: number, key: string): number {
  if (length <= 0) return 0;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % length;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + length) % length;
    case 'Home':
      return 0;
    case 'End':
      return length - 1;
    default:
      return current;
  }
}
