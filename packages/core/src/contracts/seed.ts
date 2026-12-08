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
  schemaVersion: 'seed-v1';
  domainPerimeter: 'strict-gen9-scarlet-violet';
  generatedFromCommit: string; // 40-hex vendor/pokeapi-api-data commit SHA
  nodes: {
    pokemon: Record<string, unknown>[];
    eggGroups: Record<string, unknown>[];
    moves: Record<string, unknown>[];
    abilities: Record<string, unknown>[];
    natures: Record<string, unknown>[];
  };
  edges: {
    inEggGroup: Array<{ from: string; to: string }>;
    learnsMove: Array<{ from: string; to: string; props: Record<string, unknown> }>;
    hasAbility: Array<{ from: string; to: string; props: Record<string, unknown> }>;
    evolvesTo: Array<{ from: string; to: string; props: Record<string, unknown> }>;
  };
}
