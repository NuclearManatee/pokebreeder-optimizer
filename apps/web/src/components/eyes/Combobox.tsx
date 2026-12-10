import type { ChangeEvent, KeyboardEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import type { BreederEnginePort, CatalogItem, CatalogKind } from '@pokebreeder/core';

/**
 * ARIA 1.2 editable combobox (domain-ui-design-system §3.2).
 * Backed exclusively by BreederEnginePort.searchCatalog — never by a native
 * <select> for large catalogs, and never by DSL/Cypher parsing.
 */

const MAX_SUGGESTIONS = 8;
const BLUR_CLOSE_DELAY_MS = 120;

export interface ComboboxProps {
  /** DOM id assigned to the textbox (labels point here). */
  id: string;
  label: string;
  labelId: string;
  descriptionId?: string;
  kind: CatalogKind;
  value: string | undefined;
  /** Display label for `value` when it is known up front (e.g. "Hidden Ability"). */
  valueLabel?: string;
  /** Static rows merged into the ranked suggestions (e.g. the Hidden Ability row). */
  extraOptions?: CatalogItem[];
  disabled?: boolean;
  placeholder?: string;
  /** Clear the text after a commit (multi-select "add" combobox). */
  resetAfterSelect?: boolean;
  engine: Pick<BreederEnginePort, 'searchCatalog'>;
  onSelect: (item: CatalogItem) => void;
}

export function humanizeSlug(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function renderHighlighted(label: string, query: string) {
  const needle = query.trim();
  if (!needle) return label;
  const index = label.toLowerCase().indexOf(needle.toLowerCase());
  if (index < 0) return label;
  const end = index + needle.length;
  return (
    <>
      {label.slice(0, index)}
      <strong className="font-bold text-scope-secondary">{label.slice(index, end)}</strong>
      {label.slice(end)}
    </>
  );
}

export function Combobox({
  id,
  label,
  labelId,
  descriptionId,
  kind,
  value,
  valueLabel,
  extraOptions,
  disabled = false,
  placeholder,
  resetAfterSelect = false,
  engine,
  onSelect,
}: ComboboxProps) {
  const initialLabel = valueLabel ?? (value ? humanizeSlug(value) : '');
  const [inputValue, setInputValue] = useState(initialLabel);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [results, setResults] = useState<CatalogItem[]>([]);

  const committedIdRef = useRef<string | undefined>(value);
  const committedLabelRef = useRef<string | undefined>(valueLabel ?? (value ? humanizeSlug(value) : undefined));
  const requestIdRef = useRef(0);
  const blurTimerRef = useRef<number | undefined>(undefined);
  const openRef = useRef(open);
  openRef.current = open;

  const listboxId = `${id}-listbox`;
  const optionId = (index: number) => `${id}-option-${index}`;

  // Keep the committed display label in sync with external draft hydration
  // (preset chips, Brain turns) without clobbering in-flight typing.
  useEffect(() => {
    if (committedIdRef.current === value) {
      if (value && valueLabel && !openRef.current) {
        committedLabelRef.current = valueLabel;
        setInputValue(valueLabel);
      }
      return;
    }
    committedIdRef.current = value;
    const nextLabel = valueLabel ?? (value ? humanizeSlug(value) : undefined);
    committedLabelRef.current = nextLabel;
    setInputValue(nextLabel ?? '');
    setOpen(false);
    setActiveIndex(-1);
  }, [value, valueLabel]);

  // Resolve a canonical label for externally supplied slug values.
  useEffect(() => {
    if (!value || open) return;
    const requestId = ++requestIdRef.current;
    let cancelled = false;
    void engine
      .searchCatalog(kind, value, MAX_SUGGESTIONS)
      .then((items) => {
        if (cancelled || requestId !== requestIdRef.current) return;
        const match = items.find((item) => item.id === value);
        if (!match) return;
        committedLabelRef.current = match.label;
        setInputValue(match.label);
      })
      .catch(() => {
        /* suggestions are advisory; the committed slug stays authoritative */
      });
    return () => {
      cancelled = true;
    };
  }, [engine, kind, value, open]);

  // Ranked suggestions with a stale-response guard.
  useEffect(() => {
    if (!open) return;
    const requestId = ++requestIdRef.current;
    let cancelled = false;
    void engine
      .searchCatalog(kind, inputValue, MAX_SUGGESTIONS)
      .then((items) => {
        if (cancelled || requestId !== requestIdRef.current) return;
        setResults(items.slice(0, MAX_SUGGESTIONS));
      })
      .catch(() => {
        if (cancelled || requestId !== requestIdRef.current) return;
        setResults([]);
      });
    return () => {
      cancelled = true;
    };
  }, [engine, kind, inputValue, open]);

  useEffect(() => {
    return () => {
      window.clearTimeout(blurTimerRef.current);
    };
  }, []);

  const merged: CatalogItem[] = [];
  const seen = new Set<string>();
  for (const item of [...(extraOptions ?? []), ...results]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
    if (merged.length === MAX_SUGGESTIONS) break;
  }

  useEffect(() => {
    setActiveIndex((previous) => (previous >= merged.length ? -1 : previous));
  }, [merged.length]);

  function openList() {
    window.clearTimeout(blurTimerRef.current);
    setOpen(true);
  }

  function closeList() {
    setOpen(false);
    setActiveIndex(-1);
    requestIdRef.current += 1;
  }

  function scheduleClose() {
    window.clearTimeout(blurTimerRef.current);
    blurTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      setActiveIndex(-1);
    }, BLUR_CLOSE_DELAY_MS);
  }

  function commit(item: CatalogItem) {
    window.clearTimeout(blurTimerRef.current);
    onSelect(item);
    committedLabelRef.current = item.label;
    if (!resetAfterSelect) {
      committedIdRef.current = item.id;
    }
    setInputValue(resetAfterSelect ? '' : item.label);
    setOpen(false);
    setActiveIndex(-1);
    requestIdRef.current += 1;
  }

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    setInputValue(event.target.value);
    setActiveIndex(-1);
    openList();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        if (!open) {
          openList();
          return;
        }
        if (merged.length === 0) return;
        setActiveIndex((previous) => (previous + 1) % merged.length);
        return;
      }
      case 'ArrowUp': {
        event.preventDefault();
        if (!open) {
          openList();
          return;
        }
        if (merged.length === 0) return;
        setActiveIndex((previous) => (previous <= 0 ? merged.length - 1 : previous - 1));
        return;
      }
      case 'Home': {
        if (!open || merged.length === 0) return;
        event.preventDefault();
        setActiveIndex(0);
        return;
      }
      case 'End': {
        if (!open || merged.length === 0) return;
        event.preventDefault();
        setActiveIndex(merged.length - 1);
        return;
      }
      case 'Enter': {
        if (!open || activeIndex < 0) return;
        const item = merged[activeIndex];
        if (!item) return;
        event.preventDefault();
        commit(item);
        return;
      }
      case 'Escape': {
        if (!open) return;
        event.preventDefault();
        // Close without clearing the committed value (ARIA 1.2 requirement).
        closeList();
        setInputValue(committedLabelRef.current ?? '');
        return;
      }
      default:
        return;
    }
  }

  return (
    <div className="relative">
      <input
        id={id}
        type="text"
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        aria-disabled={disabled || undefined}
        disabled={disabled}
        placeholder={placeholder}
        value={inputValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onFocus={openList}
        onBlur={scheduleClose}
        className="min-h-[44px] w-full rounded-sm border-2 border-ink-border bg-chassis-bg px-3 py-2 font-mono text-sm text-ink-light placeholder:text-ink-muted/70 disabled:cursor-not-allowed disabled:opacity-60"
      />
      {open ? (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={label}
          className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-sm border-2 border-ink-border bg-chassis-surface py-1 shadow-cel-md"
        >
          {merged.length === 0 ? (
            <li role="presentation" aria-disabled="true" className="px-3 py-2 font-mono text-xs text-ink-muted">
              No matches
            </li>
          ) : (
            merged.map((item, index) => (
              <li
                key={item.id}
                id={optionId(index)}
                role="option"
                aria-selected={index === activeIndex}
                className={`flex min-h-[44px] cursor-pointer items-center justify-between gap-2 px-3 py-2 font-mono text-sm ${
                  index === activeIndex ? 'bg-deck-cobalt text-ink-light' : 'text-ink-light'
                }`}
                onMouseDown={(event) => {
                  // Keep focus on the textbox so blur never cancels the pick.
                  event.preventDefault();
                }}
                onClick={() => commit(item)}
              >
                <span>{renderHighlighted(item.label, inputValue)}</span>
                {item.tags.length > 0 ? (
                  <span className="shrink-0 rounded-sm border border-scope-grid bg-scope-bg px-1.5 py-0.5 text-[10px] uppercase tracking-[0.08em] text-scope-text">
                    {item.tags.join(' · ')}
                  </span>
                ) : null}
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
