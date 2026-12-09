import type { ReactNode } from 'react';
import { useState } from 'react';
import type {
  ActiveQueryDraft,
  BreederEnginePort,
  BreedingPlanSubMode,
  CatalogItem,
  QueryIntent,
  SessionSettings,
  TerminalFieldDescriptor,
} from '@pokebreeder/core';
import { Combobox, humanizeSlug } from './Combobox';

/**
 * Generic 5-widget Guided Terminal field renderer (domain-ui-decoupling §2.1
 * Pattern B). Purely declarative: every value lives in ActiveQueryDraft and is
 * mapped by the GuidedTerminal store actions — zero DSL/Cypher surface here.
 */

export const HIDDEN_ABILITY_ID = '__hidden';

export type GuidedFieldValue = string | string[] | boolean | number | undefined;

const ENTITY_STRING_KEYS = [
  'targetPokemon',
  'partnerPokemon',
  'move',
  'nature',
  'fromPokemon',
  'toPokemon',
  'groupA',
  'groupB',
] as const;

type EntityStringKey = (typeof ENTITY_STRING_KEYS)[number];

const CONSTRAINT_KEYS = ['allowMirrorHerb', 'allowDitto', 'forbidTrade', 'forbidEvoItems'] as const;

type ConstraintKey = (typeof CONSTRAINT_KEYS)[number];

const HIDDEN_ABILITY_OPTION: CatalogItem = {
  id: HIDDEN_ABILITY_ID,
  label: 'Hidden Ability',
  kind: 'ability',
  tags: ['Special'],
};

function isEntityStringKey(fieldId: string): fieldId is EntityStringKey {
  return (ENTITY_STRING_KEYS as readonly string[]).includes(fieldId);
}

function isConstraintKey(fieldId: string): fieldId is ConstraintKey {
  return (CONSTRAINT_KEYS as readonly string[]).includes(fieldId);
}

/** Reads the current draft value for a schema field (no DSL representation involved). */
export function readFieldValue(draft: ActiveQueryDraft, fieldId: string): GuidedFieldValue {
  if (fieldId === 'intent') return draft.intent;
  if (fieldId === 'subMode') return draft.subMode;
  if (fieldId === 'ability') {
    const ability = draft.entities.ability;
    if (!ability) return undefined;
    return ability.kind === 'hidden' ? HIDDEN_ABILITY_ID : ability.slug;
  }
  if (fieldId === 'hatchBooster') return draft.entities.hatchBooster === true;
  if (fieldId === 'excludedFamilies') return [...draft.constraints.excludedFamilies];
  if (fieldId === 'maxHops') return draft.constraints.maxHops;
  if (isConstraintKey(fieldId)) return draft.constraints[fieldId];
  if (isEntityStringKey(fieldId)) return draft.entities[fieldId];
  return undefined;
}

/**
 * Builds the partial ActiveQueryDraft patch for a field edit. Constraint edits
 * also keep `overrides` aligned with SessionSettings so a toggled value is
 * never silently shadowed by a stale per-turn override.
 */
export function buildFieldPatch(
  draft: ActiveQueryDraft,
  field: TerminalFieldDescriptor,
  value: GuidedFieldValue,
  settings: SessionSettings
): Partial<ActiveQueryDraft> {
  switch (field.id) {
    case 'intent': {
      return typeof value === 'string' ? { intent: value as QueryIntent } : {};
    }
    case 'subMode': {
      return { subMode: typeof value === 'string' ? (value as BreedingPlanSubMode) : undefined };
    }
    case 'ability': {
      const entities = { ...draft.entities };
      if (typeof value !== 'string' || value === '') {
        delete entities.ability;
      } else if (value === HIDDEN_ABILITY_ID) {
        entities.ability = { kind: 'hidden' };
      } else {
        entities.ability = { kind: 'named', slug: value };
      }
      return { entities };
    }
    case 'hatchBooster': {
      const entities = { ...draft.entities };
      if (value === true) {
        entities.hatchBooster = true;
      } else {
        delete entities.hatchBooster;
      }
      return { entities };
    }
    case 'excludedFamilies': {
      const next = Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === 'string')
        : [];
      return {
        constraints: { ...draft.constraints, excludedFamilies: Array.from(new Set(next)) },
      };
    }
    case 'maxHops': {
      const numeric = typeof value === 'number' ? value : draft.constraints.maxHops;
      const clamped = Math.min(3, Math.max(1, Math.round(numeric))) as 1 | 2 | 3;
      return { constraints: { ...draft.constraints, maxHops: clamped } };
    }
    default:
      break;
  }

  if (isConstraintKey(field.id)) {
    const key = field.id;
    const next = typeof value === 'boolean' ? value : false;
    const constraints = { ...draft.constraints, [key]: next };
    const overrides = { ...draft.overrides };
    if (next === settings[key]) {
      delete overrides[key];
    } else {
      overrides[key] = next;
    }
    return { constraints, overrides };
  }

  if (isEntityStringKey(field.id)) {
    const key = field.id;
    const entities = { ...draft.entities };
    const text = typeof value === 'string' && value !== '' ? value : undefined;
    if (text === undefined) {
      delete entities[key];
    } else {
      entities[key] = text;
    }
    return { entities };
  }

  return {};
}

export interface GuidedFieldProps {
  field: TerminalFieldDescriptor;
  draft: ActiveQueryDraft;
  /** True when this field diverges from SessionSettings (yellow TURN OVERRIDE pill). */
  overridden: boolean;
  engine: Pick<BreederEnginePort, 'searchCatalog'>;
  onValueChange: (fieldId: string, value: GuidedFieldValue) => void;
}

export function GuidedField({ field, draft, overridden, engine, onValueChange }: GuidedFieldProps) {
  const [multiLabels, setMultiLabels] = useState<Record<string, string>>({});

  // Hidden fields are not rendered at all (no layout placeholder).
  if (field.visibleWhen && !field.visibleWhen(draft)) return null;

  const disabled = field.disabledWhen ? field.disabledWhen(draft) : false;
  const controlId = `guided-${field.id}`;
  const labelId = `${controlId}-label`;
  const descriptionId = field.description ? `${controlId}-description` : undefined;
  const rawValue = readFieldValue(draft, field.id);

  const describedBy = descriptionId;

  let control: ReactNode;

  switch (field.control) {
    case 'entity-single': {
      const singleValue = typeof rawValue === 'string' ? rawValue : undefined;
      const valueLabel = singleValue === HIDDEN_ABILITY_ID ? 'Hidden Ability' : undefined;
      control = (
        <Combobox
          id={controlId}
          label={field.label}
          labelId={labelId}
          descriptionId={describedBy}
          kind={field.catalog ?? 'pokemon'}
          value={singleValue}
          valueLabel={valueLabel}
          extraOptions={field.catalog === 'ability' ? [HIDDEN_ABILITY_OPTION] : undefined}
          disabled={disabled}
          placeholder={`Search ${field.catalog ?? 'pokemon'}…`}
          engine={engine}
          onSelect={(item) => onValueChange(field.id, item.id)}
        />
      );
      break;
    }

    case 'entity-multi': {
      const selectedValues = Array.isArray(rawValue) ? rawValue : [];
      control = (
        <div className="grid gap-2">
          <ul aria-label={`${field.label} selected`} className="flex flex-wrap gap-1">
            {selectedValues.map((entry) => {
              const entryLabel = multiLabels[entry] ?? humanizeSlug(entry);
              return (
                <li
                  key={entry}
                  className="flex min-h-[44px] items-center gap-1 rounded-sm border border-scope-grid bg-scope-bg px-2 py-1 font-mono text-xs text-scope-text"
                >
                  <span>{entryLabel}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${entryLabel}`}
                    disabled={disabled}
                    onClick={() =>
                      onValueChange(
                        field.id,
                        selectedValues.filter((value) => value !== entry)
                      )
                    }
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-sm border border-scope-grid text-scope-text hover:bg-scope-grid"
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <Combobox
            id={`${controlId}-add`}
            label={`${field.label} (add)`}
            labelId={labelId}
            descriptionId={describedBy}
            kind={field.catalog ?? 'pokemon'}
            value={undefined}
            disabled={disabled}
            placeholder={`Add ${field.catalog ?? 'entity'}…`}
            resetAfterSelect
            engine={engine}
            onSelect={(item) => {
              setMultiLabels((previous) =>
                previous[item.id] === item.label ? previous : { ...previous, [item.id]: item.label }
              );
              if (selectedValues.includes(item.id)) return;
              onValueChange(field.id, [...selectedValues, item.id]);
            }}
          />
        </div>
      );
      break;
    }

    case 'boolean-flag': {
      const checked = rawValue === true;
      control = (
        <button
          type="button"
          id={controlId}
          role="switch"
          aria-checked={checked}
          aria-labelledby={labelId}
          aria-describedby={describedBy}
          aria-disabled={disabled || undefined}
          disabled={disabled}
          onClick={() => onValueChange(field.id, !checked)}
          className="flex min-h-[44px] w-fit items-center gap-3 rounded-sm border-2 border-ink-border bg-chassis-bg px-3 py-2 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span
            aria-hidden="true"
            className={`relative inline-block h-6 w-11 rounded-full border border-ink-border transition-colors duration-[120ms] ${
              checked ? 'bg-status-online' : 'bg-status-off'
            }`}
          >
            <span
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-chassis-bg transition-[left] duration-[120ms] ${
                checked ? 'left-[22px]' : 'left-0.5'
              }`}
            />
          </span>
          <span className="font-mono text-xs font-bold uppercase tracking-[0.12em] text-ink-light">
            {checked ? 'ON' : 'OFF'}
          </span>
        </button>
      );
      break;
    }

    case 'enum-select': {
      const selected = typeof rawValue === 'string' ? rawValue : '';
      control = (
        <select
          id={controlId}
          value={selected}
          disabled={disabled}
          aria-disabled={disabled || undefined}
          aria-describedby={describedBy}
          onChange={(event) =>
            onValueChange(field.id, event.target.value === '' ? undefined : event.target.value)
          }
          className="min-h-[44px] w-full rounded-sm border-2 border-ink-border bg-chassis-bg px-3 py-2 font-mono text-sm text-ink-light disabled:cursor-not-allowed disabled:opacity-60"
        >
          {field.required ? null : <option value="">—</option>}
          {(field.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
      break;
    }

    case 'number-range': {
      const numeric =
        typeof rawValue === 'number'
          ? rawValue
          : typeof field.defaultValue === 'number'
            ? field.defaultValue
            : (field.min ?? 0);
      control = (
        <div className="flex items-center gap-3">
          <input
            id={controlId}
            type="range"
            min={field.min ?? 0}
            max={field.max ?? 10}
            step={1}
            value={numeric}
            disabled={disabled}
            aria-disabled={disabled || undefined}
            aria-describedby={describedBy}
            onChange={(event) => onValueChange(field.id, Number(event.target.value))}
            className="min-h-[44px] flex-1 accent-status-warn"
          />
          <output htmlFor={controlId} className="min-w-[2ch] font-mono text-sm text-scope-text">
            {numeric}
          </output>
        </div>
      );
      break;
    }

    default:
      control = null;
  }

  const labelTarget = field.control === 'entity-multi' ? `${controlId}-add` : controlId;

  return (
    <div
      data-field-id={field.id}
      data-disabled={disabled || undefined}
      className={`grid gap-1.5 border-b border-scope-grid/40 py-2.5 transition-[opacity,max-height] duration-[120ms] ease-out ${
        disabled ? 'opacity-60' : ''
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <label
          id={labelId}
          htmlFor={labelTarget}
          className="font-display text-xs font-bold uppercase tracking-[0.14em] text-scope-secondary"
        >
          {field.label}
        </label>
        {field.required ? (
          <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-status-warn">
            Required
          </span>
        ) : null}
        {overridden ? (
          <span
            className="rounded-sm border border-ink-border bg-status-warn px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-ink-on-warn shadow-cel-sm"
            title="This draft value differs from Machine Settings for this turn only."
          >
            TURN OVERRIDE
          </span>
        ) : null}
      </div>
      {control}
      {field.description ? (
        <p id={descriptionId} className="font-mono text-[11px] leading-snug text-ink-muted">
          {field.description}
        </p>
      ) : null}
    </div>
  );
}
