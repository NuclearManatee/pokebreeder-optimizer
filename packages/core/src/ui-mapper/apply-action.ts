import {
  DEFAULT_SETTINGS,
  type ActiveQueryDraft,
  type SessionSettings,
} from '../contracts/query-ir.js';
import type { GraphAction } from '../contracts/graph-vm.js';

/**
 * Pure reducer applying a GraphAction onto an ActiveQueryDraft without mutating SessionSettings.
 */
export function applyGraphAction(
  draft: ActiveQueryDraft,
  action: GraphAction,
  sessionSettings: SessionSettings = DEFAULT_SETTINGS
): ActiveQueryDraft {
  switch (action.type) {
    case 'EXCLUDE_ENTITY': {
      const nextExcluded = draft.constraints.excludedFamilies.includes(action.familyBaseSlug)
        ? draft.constraints.excludedFamilies
        : [...draft.constraints.excludedFamilies, action.familyBaseSlug];
      return {
        ...draft,
        constraints: { ...draft.constraints, excludedFamilies: nextExcluded },
      };
    }
    case 'INCLUDE_ENTITY': {
      return {
        ...draft,
        constraints: {
          ...draft.constraints,
          excludedFamilies: draft.constraints.excludedFamilies.filter(
            (s) => s !== action.familyBaseSlug
          ),
        },
      };
    }
    case 'SET_TARGET': {
      return {
        ...draft,
        intent: 'breeding_plan',
        subMode: 'target_plan',
        entities: {
          ...draft.entities,
          targetPokemon: action.pokemonSlug,
          hatchBooster: undefined,
        },
      };
    }
    case 'TOGGLE_CONSTRAINT_TAG': {
      const key = action.constraintKey;
      const nextValue = !draft.constraints[key];
      const nextConstraints = { ...draft.constraints, [key]: nextValue };
      const nextOverrides = { ...draft.overrides };
      if (nextValue === sessionSettings[key]) {
        delete nextOverrides[key];
      } else {
        nextOverrides[key] = nextValue;
      }
      return {
        ...draft,
        constraints: nextConstraints,
        overrides: nextOverrides,
      };
    }
    case 'SELECT_PATH':
    case 'INSPECT':
    default:
      return draft;
  }
}
