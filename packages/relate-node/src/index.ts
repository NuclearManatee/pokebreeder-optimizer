import { execFileSync } from 'node:child_process';
import { Database, type Connection, type ParamValue, type Row } from '@relate/relate';
import type { GraphRunner } from '@pokebreeder/core';

export interface OpenRelateOptions {
  /** Defaults to `true`. Write mode (`false`) is reserved strictly for `tools/etl`. */
  readOnly?: boolean;
}

export interface RelateStore extends GraphRunner {
  readonly path: string;
  readonly readOnly: boolean;
  querySync<T = Row>(cypher: string, params?: Record<string, ParamValue>): T[];
  begin(): void;
  commit(): string | null;
  rollback(): void;
  checkpoint(): void;
}

/**
 * Thrown when opening a `.rl` store in writable mode collides with an existing writer lock.
 */
export class RelateWriteLockError extends Error {
  constructor(dbPath: string, cause?: unknown) {
    super(`RelateDB single-writer lock collision on "${dbPath}". Close the active writer or open with { readOnly: true }.`);
    this.name = 'RelateWriteLockError';
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

/**
 * Opens a RelateDB store via `@relate/relate`.
 * Defaults to `{ readOnly: true }` so query consumers never contend for the single-writer lock.
 */
export function openRelateStore(dbPath: string, options: OpenRelateOptions = {}): RelateStore {
  const readOnly = options.readOnly ?? true;
  let db: Database;
  try {
    db = Database.open(dbPath, { readOnly });
  } catch (err) {
    if (!readOnly) {
      throw new RelateWriteLockError(dbPath, err);
    }
    throw err;
  }

  const conn: Connection = db.connect();

  return {
    path: dbPath,
    readOnly,
    async query<T = Record<string, unknown>>(
      cypher: string,
      params?: Record<string, unknown>
    ): Promise<T[]> {
      const res = await conn.queryAsync(cypher, params as Record<string, ParamValue> | undefined);
      return res.rows as T[];
    },
    querySync<T = Row>(cypher: string, params?: Record<string, ParamValue>): T[] {
      const res = conn.query(cypher, params);
      return res.rows as T[];
    },
    begin(): void {
      conn.begin();
    },
    commit(): string | null {
      return conn.commit();
    },
    rollback(): void {
      conn.rollback();
    },
    checkpoint(): void {
      if (!readOnly) {
        db.checkpoint();
      }
    },
  };
}

/**
 * Opens a read-only `GraphRunner` backed by `@relate/relate`.
 */
export function createRelateGraphRunner(dbPath: string): GraphRunner {
  return openRelateStore(dbPath, { readOnly: true });
}

/**
 * Documented fallback (`domain-schema-gen9-relate` §4) invoking the official `relate` CLI binary
 * via `child_process` when a host OS lacks prebuilt native `@relate/relate` bindings.
 */
export function runRelateCliFallback(dbPath: string, cypher: string): string {
  return execFileSync('relate', ['--db', dbPath, '--format', 'json', cypher], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Legacy B00 stub preserved for downstream workspace stubs (`apps/cli`, `tools/synth`, `tools/eval`)
 * until their respective blocks (`B03`, `B05`) wire `createRelateGraphRunner('data/pokedex.rl')`.
 */
export function createRelateNodeStub(): GraphRunner {
  return {
    async query() {
      throw new Error('Use createRelateGraphRunner(dbPath) to query data/pokedex.rl.');
    },
  };
}
