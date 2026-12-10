import type { ActiveQueryDraft } from '@pokebreeder/core';

/**
 * Examples area data. Structured examples run a deterministic IR through
 * solveStructured (never the Brain NL path). Brain examples fill the CLI prompt
 * with the exact stored prompt and ask once through the local Brain.
 *
 * Labels describe intent, not guaranteed routes: a chain may correctly return
 * `[]` under a restrictive Max Hops, and the no-route example shows the
 * solver's actual empty result.
 */
export interface StructuredExample {
  id: string;
  /** Purpose label shown on the button. */
  label: string;
  /** Exact query echoed in the CLI when the example runs. */
  prompt: string;
  /** Fresh ActiveQueryDraft per click; per-turn overrides stay on the query. */
  make(): ActiveQueryDraft;
}

export interface BrainExample {
  id: string;
  /** The only visible text; it is also the accessible name of the button. */
  description: string;
  /** Exact prompt filled into the CLI and asked once. */
  prompt: string;
}

const DEFAULT_CONSTRAINTS = {
  allowMirrorHerb: false,
  allowDitto: true,
  forbidTrade: false,
  forbidEvoItems: false,
  maxHops: 3 as const,
  excludedFamilies: [] as string[],
};

export const STRUCTURED_EXAMPLES: ReadonlyArray<StructuredExample> = [
  {
    id: 'multi-hop-chain',
    label: 'MULTI-HOP CHAIN · Belly Drum → Charmander',
    prompt: 'Show a multi-hop Egg Move chain for Belly Drum on Charmander.',
    make: () => ({
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      subMode: 'target_plan',
      entities: { targetPokemon: 'charmander', move: 'belly-drum' },
      constraints: { ...DEFAULT_CONSTRAINTS, excludedFamilies: [] },
      overrides: {},
    }),
  },
  {
    id: 'mirror-herb-0hop',
    label: 'MIRROR HERB · 0-hop transfer',
    prompt: 'Transfer Fake Out to Raichu with Mirror Herb, without Ditto.',
    make: () => ({
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      subMode: 'target_plan',
      entities: { targetPokemon: 'raichu', move: 'fake-out' },
      constraints: { ...DEFAULT_CONSTRAINTS, excludedFamilies: [], allowMirrorHerb: true, allowDitto: false },
      overrides: { allowMirrorHerb: true, allowDitto: false },
    }),
  },
  {
    id: 'no-route-empty',
    label: 'EMPTY [] · Dragon Dance → Gengar',
    prompt: 'Show a breeding route for Dragon Dance on Gengar.',
    make: () => ({
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      subMode: 'target_plan',
      entities: { targetPokemon: 'gengar', move: 'dragon-dance' },
      constraints: { ...DEFAULT_CONSTRAINTS, excludedFamilies: [] },
      overrides: {},
    }),
  },
  {
    id: 'abstain-battle-stats',
    label: 'ABSTAIN · battle stats',
    prompt: 'What EV spread and IVs should I give Dragonite for VGC?',
    make: () => ({
      schemaVersion: 'ir-v1',
      intent: 'abstain',
      abstainReason: 'battle_stats',
      entities: {},
      constraints: { ...DEFAULT_CONSTRAINTS, excludedFamilies: [] },
      overrides: {},
    }),
  },
];

export const BRAIN_EXAMPLES: ReadonlyArray<BrainExample> = [
  {
    id: 'brain-dragon-dance-squirtle',
    description: 'Dragon Dance → Squirtle · multi-hop route',
    prompt: 'How can I breed Dragon Dance onto Squirtle?',
  },
  {
    id: 'brain-belly-drum-charmander',
    description: 'Belly Drum → Charmander · Mirror Herb-free chain',
    prompt: 'How can I breed Belly Drum onto Charmander without Mirror Herb?',
  },
  {
    id: 'brain-fake-out-raichu',
    description: 'Fake Out → Raichu · Mirror Herb transfer',
    prompt: 'How can I transfer Fake Out to Raichu with Mirror Herb and no Ditto?',
  },
  {
    id: 'brain-monster-water1-bridge',
    description: 'Monster ↔ Water 1 · Egg Group bridge',
    prompt: 'Which Pokémon bridge the Monster and Water 1 Egg Groups?',
  },
];
