import { describe, expect, it } from 'vitest';
import {
  DslParseError,
  getCanonicalEntityName,
  resolveEntitySlug,
  searchCatalogItems,
} from './entity-resolver.js';

describe('packages/core/src/dsl · entity resolver (B02-M05 + B02-L10)', () => {
  it('throws deterministic ambiguity errors for duplicate display names instead of first-match (B02-M05)', () => {
    // Both catalog abilities are named "As One" (as-one-glastrier / as-one-spectrier).
    // Resolving by display name alone must refuse to guess, deterministically.
    try {
      resolveEntitySlug('ability', 'As One');
      throw new Error('Expected resolveEntitySlug to throw for the ambiguous "As One" name.');
    } catch (err) {
      expect(err).toBeInstanceOf(DslParseError);
      const parseErr = err as DslParseError;
      expect(parseErr.code).toBe('ENTITY_UNRESOLVED');
      expect(parseErr.message).toContain('Ambiguous');
      expect(parseErr.message).toContain('As One');
      expect(parseErr.message).toContain('as-one-glastrier');
      expect(parseErr.message).toContain('as-one-spectrier');
    }
  });

  it('round-trips disambiguated canonical names for duplicate display names (B02-M05)', () => {
    // Unique display names stay untouched.
    expect(getCanonicalEntityName('ability', 'blaze')).toBe('Blaze');
    expect(getCanonicalEntityName('pokemon', 'squirtle')).toBe('Squirtle');

    // Duplicated display names get a deterministic slug-derived discriminator,
    // so formatDsl round-trips the exact form instead of always glastrier.
    expect(getCanonicalEntityName('ability', 'as-one-glastrier')).toBe('As One (Glastrier)');
    expect(getCanonicalEntityName('ability', 'as-one-spectrier')).toBe('As One (Spectrier)');

    expect(resolveEntitySlug('ability', 'As One (Glastrier)')).toBe('as-one-glastrier');
    expect(resolveEntitySlug('ability', 'As One (Spectrier)')).toBe('as-one-spectrier');

    // Existing parenthesized sibling names (ETL-generated) keep resolving.
    expect(resolveEntitySlug('pokemon', 'Maushold (Family of Three)')).toBe(
      'maushold-family-of-three'
    );
    expect(getCanonicalEntityName('pokemon', 'maushold-family-of-three')).toBe(
      'Maushold (Family of Three)'
    );
  });

  it('orders equal-score catalog search hits by code units, not host locale (B02-L10)', () => {
    const hits = searchCatalogItems('pokemon', 'porygon', 8).map((item) => item.id);
    // Code-unit ordering ('-' = 0x2D < '2' = 0x32) puts Porygon-Z before
    // Porygon2; a host-locale localeCompare (en-US) would flip them.
    expect(hits).toEqual(['porygon', 'porygon-z', 'porygon2']);
  });
});
