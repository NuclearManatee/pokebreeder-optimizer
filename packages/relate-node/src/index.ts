import type { GraphRunner } from '@pokebreeder/core';

/** Placeholder Node RelateDB adapter stub (implemented in B01/B02). */
export function createRelateNodeStub(): GraphRunner {
  return {
    async query() {
      throw new Error('RelateNode adapter not yet implemented (B01/B02).');
    },
  };
}
