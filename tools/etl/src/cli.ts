import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildAllStores } from './build-stores.ts';
import { extractStrictSvGraph } from './extract.ts';
import { postprocessGraph } from './postprocess.ts';
import { createPokeApiValidator } from './schema-validator.ts';

function resolveRepoRoot(): string {
  // When invoked via `npm run etl -w tools/etl`, cwd is `tools/etl`
  let cur = process.cwd();
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(cur, 'vendor', 'pokeapi-api-data')) && existsSync(join(cur, 'packages', 'core'))) {
      return cur;
    }
    cur = resolve(cur, '..');
  }
  throw new Error(`Cannot locate repository root from cwd: ${process.cwd()}`);
}

function getSubmoduleCommit(rootDir: string): string {
  const out = execFileSync('git', ['-C', join(rootDir, 'vendor', 'pokeapi-api-data'), 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (!/^[a-f0-9]{40}$/.test(out)) {
    throw new Error(`Invalid submodule commit SHA: "${out}"`);
  }
  return out;
}

export function runEtl(): void {
  const rootDir = resolveRepoRoot();
  const apiRoot = join(rootDir, 'vendor', 'pokeapi-api-data', 'data', 'api', 'v2');
  const schemaRoot = join(rootDir, 'vendor', 'pokeapi-api-data', 'data', 'schema');
  const overridesPath = join(rootDir, 'tools', 'etl', 'overrides', 'regional-evolutions.json');

  if (!existsSync(apiRoot)) {
    throw new Error(`Missing PokéAPI checkout at ${apiRoot}. Run: npm run etl:init-data`);
  }

  const commit = getSubmoduleCommit(rootDir);
  const validator = createPokeApiValidator(schemaRoot);
  const rawGraph = extractStrictSvGraph(apiRoot, validator, commit);
  const finalGraph = postprocessGraph(rawGraph, overridesPath);
  const result = buildAllStores(rootDir, finalGraph);

  console.log(
    `[etl] Built Strict Gen 9 stores from ${commit.slice(0, 12)}: ` +
      `${finalGraph.pokemon.length} Pokemon, ${finalGraph.moves.length} Moves, ` +
      `${finalGraph.abilities.length} Abilities, ${finalGraph.eggGroups.length} EggGroups, ` +
      `${finalGraph.natures.length} Natures.`
  );
  console.log(`[etl] data/pokedex.rl -> ${result.rlPath}`);
  console.log(`[etl] seed -> ${result.seedPath} (${result.seedHash12})`);
  console.log(`[etl] catalog.ts -> ${result.catalogPath} (${result.catalogBytes} bytes)`);
}

runEtl();
