import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { nextTabIndex } from '../../app/tabs';

export interface TabListProps<T extends string> {
  tabs: readonly T[];
  labels: Record<T, string>;
  active: T;
  onChange(tab: T): void;
  /** Tab id prefix; panels use the stable id `panel-${tab}`. */
  idPrefix: string;
  ariaLabel: string;
  className?: string;
}

/**
 * WAI-ARIA tablist with roving tabindex and ArrowLeft/Right/Home/End navigation
 * (domain-ui-design-system §3.4).
 */
export function TabList<T extends string>({
  tabs,
  labels,
  active,
  onChange,
  idPrefix,
  ariaLabel,
  className,
}: TabListProps<T>): ReactNode {
  const refs = useRef(new Map<T, HTMLButtonElement | null>());

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const currentIndex = tabs.indexOf(active);
    const nextIndex = nextTabIndex(tabs.length, currentIndex, event.key);
    if (nextIndex === currentIndex) return;
    const next = tabs[nextIndex];
    if (!next) return;
    event.preventDefault();
    onChange(next);
    refs.current.get(next)?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={className ?? 'flex flex-wrap gap-1 border-b-2 border-ink-border pb-1'}
    >
      {tabs.map((tab) => {
        const selected = tab === active;
        return (
          <button
            key={tab}
            ref={(node) => {
              refs.current.set(tab, node);
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${tab}`}
            aria-selected={selected}
            aria-controls={`panel-${tab}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab)}
            className={`min-h-11 rounded-t-sm border-2 border-b-0 border-ink-border px-2 font-display text-[11px] font-bold tracking-[0.08em] ${
              selected
                ? 'bg-scope-bg text-scope-text'
                : 'bg-chassis-bg text-ink-muted hover:text-ink-light'
            }`}
          >
            [ {labels[tab]} ]
          </button>
        );
      })}
    </div>
  );
}
