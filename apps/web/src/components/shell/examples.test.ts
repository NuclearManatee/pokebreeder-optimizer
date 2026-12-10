import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@pokebreeder/core';

import { BRAIN_EXAMPLES, STRUCTURED_EXAMPLES } from './examples';

function byId(id: string) {
  const example = STRUCTURED_EXAMPLES.find((entry) => entry.id === id);
  if (!example) throw new Error(`missing example ${id}`);
  return example;
}

describe('structured examples · exact deterministic IRs', () => {
  it('offers exactly four structured examples with the agreed prompts', () => {
    expect(STRUCTURED_EXAMPLES.map((entry) => entry.prompt)).toEqual([
      'Show a multi-hop Egg Move chain for Belly Drum on Charmander.',
      'Transfer Fake Out to Raichu with Mirror Herb, without Ditto.',
      'Show a breeding route for Dragon Dance on Gengar.',
      'What EV spread and IVs should I give Dragonite for VGC?',
    ]);
  });

  it('mirror herb example turns Mirror Herb on and Ditto off per turn only', () => {
    const ir = byId('mirror-herb-0hop').make();
    expect(ir.entities).toEqual({ targetPokemon: 'raichu', move: 'fake-out' });
    expect(ir.constraints).toMatchObject({ allowMirrorHerb: true, allowDitto: false });
    expect(ir.overrides).toEqual({ allowMirrorHerb: true, allowDitto: false });
  });

  it('empty and multi-hop examples use default constraints and no overrides', () => {
    for (const id of ['no-route-empty', 'multi-hop-chain']) {
      const ir = byId(id).make();
      expect(ir.intent).toBe('breeding_plan');
      expect(ir.constraints).toMatchObject({
        allowMirrorHerb: DEFAULT_SETTINGS.allowMirrorHerb,
        allowDitto: DEFAULT_SETTINGS.allowDitto,
        maxHops: DEFAULT_SETTINGS.maxHops,
      });
      expect(ir.overrides).toEqual({});
    }
  });

  it('abstain example is an abstain IR with the battle_stats reason', () => {
    const ir = byId('abstain-battle-stats').make();
    expect(ir.intent).toBe('abstain');
    expect(ir.abstainReason).toBe('battle_stats');
    expect(ir.overrides).toEqual({});
  });

  it('every make() call returns a fresh draft so callers cannot mutate shared examples', () => {
    const first = byId('mirror-herb-0hop').make();
    first.overrides.allowDitto = true;
    first.constraints.excludedFamilies.push('squirtle');
    const second = byId('mirror-herb-0hop').make();
    expect(second.overrides).toEqual({ allowMirrorHerb: true, allowDitto: false });
    expect(second.constraints.excludedFamilies).toEqual([]);
  });
});

describe('Brain examples · description-only buttons with exact prompts', () => {
  it('stores the exact prompts and shows only the descriptions', () => {
    expect(BRAIN_EXAMPLES.map((entry) => entry.description)).toEqual([
      'Dragon Dance → Squirtle · multi-hop route',
      'Belly Drum → Charmander · Mirror Herb-free chain',
      'Fake Out → Raichu · Mirror Herb transfer',
      'Monster ↔ Water 1 · Egg Group bridge',
    ]);
    expect(BRAIN_EXAMPLES.map((entry) => entry.prompt)).toEqual([
      'How can I breed Dragon Dance onto Squirtle?',
      'How can I breed Belly Drum onto Charmander without Mirror Herb?',
      'How can I transfer Fake Out to Raichu with Mirror Herb and no Ditto?',
      'Which Pokémon bridge the Monster and Water 1 Egg Groups?',
    ]);
  });
});
