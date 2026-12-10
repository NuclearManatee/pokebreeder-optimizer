import { describe, expect, it } from 'vitest';
import { levenshteinDistance, normalizeText } from '@pokebreeder/core';
import {
  TYPO_BANLIST,
} from '../apigen/stage1-format.ts';
import {
  applyNaturalTypoPerturbation,
} from './teacher-router.ts';

function banlistCollides(token: string): boolean {
  if (TYPO_BANLIST.has(token)) return true;
  for (const banned of TYPO_BANLIST) {
    const maxDist = banned.length <= 4 ? 1 : 2;
    if (Math.abs(token.length - banned.length) > maxDist) continue;
    if (levenshteinDistance(token, banned) <= 1) return true;
  }
  return false;
}

describe('B03-L3 · typo perturbation never produces a banlist word', () => {
  it('rejects a transposition that would yield the banlist word "without" and picks another offset', () => {
    // 'wihtout' transposed at offset j=2 (h,t) yields exactly 'without'.
    // seedHash 32 selects this single candidate word and offset index 2 (of 6).
    const text = 'wihtout now';
    const result = applyNaturalTypoPerturbation(text, 32);
    expect(result).not.toBe(text); // a perturbation still happened
    expect(result).not.toContain('without');
    expect(banlistCollides(normalizeText(result).split(/[^a-z0-9]+/).find((t) => t.length >= 5)!)).toBe(false);
  });

  it('never emits a token inside TYPO_BANLIST or within edit distance 1 of one (property sweep)', () => {
    const text =
      'please wihtout salt alwlo brede someone correctly regarding another attacks';
    for (let hash = 0; hash < 512; hash++) {
      const result = applyNaturalTypoPerturbation(text, hash);
      for (const tok of normalizeText(result).split(/[^a-z0-9]+/)) {
        if (tok.length < 5) continue;
        // Only mutated tokens need checking; assert the invariant on every 5+ token anyway.
        expect(banlistCollides(tok), `token "${tok}" collides with the typo banlist (hash=${hash})`).toBe(false);
      }
    }
  });

  it('returns the text unchanged when no candidate word exists', () => {
    expect(applyNaturalTypoPerturbation('no way now', 7)).toBe('no way now');
  });

  it('still perturbs clean candidate words for some seeds (mutations are not disabled)', () => {
    const text = 'someone correctly regarding another pikachu attacks';
    let mutated = 0;
    for (let hash = 0; hash < 64; hash++) {
      if (applyNaturalTypoPerturbation(text, hash) !== text) mutated++;
    }
    expect(mutated).toBeGreaterThan(0);
  });
});
