import Ajv, { type ValidateFunction } from 'ajv';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export type PokéApiResourceKind =
  | 'ability'
  | 'egg-group'
  | 'evolution-chain'
  | 'move'
  | 'nature'
  | 'pokemon'
  | 'pokemon-form'
  | 'pokemon-species';

export interface PokeApiValidator {
  validate(kind: PokéApiResourceKind, data: unknown, sourcePath: string): void;
}

function collectJsonFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectJsonFiles(full, out);
    } else if (entry.endsWith('.json')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Loads PokéAPI JSON Schemas from `vendor/pokeapi-api-data/data/schema/v2/`
 * and compiles Ajv validators for every consumed resource kind.
 */
export function createPokeApiValidator(schemaRoot: string): PokeApiValidator {
  const AjvCtor = (Ajv as unknown as { default?: typeof Ajv }).default ?? Ajv;
  const ajv = new AjvCtor({
    strict: false,
    validateSchema: false,
    allErrors: false,
  });

  const v2Root = join(schemaRoot, 'v2');
  for (const file of collectJsonFiles(v2Root)) {
    const rel = relative(schemaRoot, file).replaceAll('\\', '/');
    const schemaId = `/schema/${rel}`;
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    delete raw.$schema;
    ajv.addSchema(raw, schemaId);
  }

  const validators = new Map<PokéApiResourceKind, ValidateFunction>();
  const kinds: PokéApiResourceKind[] = [
    'ability',
    'egg-group',
    'evolution-chain',
    'move',
    'nature',
    'pokemon',
    'pokemon-form',
    'pokemon-species',
  ];

  for (const kind of kinds) {
    const schemaId = `/schema/v2/${kind}/$id/index.json`;
    const fn = ajv.getSchema(schemaId);
    if (!fn) {
      throw new Error(`Missing PokéAPI JSON Schema: ${schemaId}`);
    }
    validators.set(kind, fn);
  }

  return {
    validate(kind: PokéApiResourceKind, data: unknown, sourcePath: string): void {
      const fn = validators.get(kind);
      if (!fn) {
        throw new Error(`No validator registered for kind "${kind}"`);
      }
      if (!fn(data)) {
        const msg = ajv.errorsText(fn.errors);
        throw new Error(`PokéAPI schema validation failed for ${kind} (${sourcePath}): ${msg}`);
      }
    },
  };
}
