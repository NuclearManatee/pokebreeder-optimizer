/**
 * Minimal read-only Cypher query runner abstraction implemented by
 * Node (@pokebreeder/relate-node) and Browser WASM (B07a) adapters.
 */
export interface GraphRunner {
  query<T = Record<string, unknown>>(
    cypher: string,
    params?: Record<string, unknown>
  ): Promise<T[]>;
}

/**
 * Compressed RelateDB seed payload hydrated into browser OPFS (B01 / B07a).
 */
export interface PokedexSeedPayload {
  readonly schemaVersion: string;
  readonly generatedAt: string;
  readonly statements: readonly string[];
}
