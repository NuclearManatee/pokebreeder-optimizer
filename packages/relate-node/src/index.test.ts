import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRelateGraphRunner, openRelateStore, RelateWriteLockError } from './index.js';

const tempDirs: string[] = [];

function makeTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pokebreeder-relate-'));
  tempDirs.push(dir);
  return join(dir, 'test.rl');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('@pokebreeder/relate-node', () => {
  it('opens an in-memory store, writes, and executes parameterized Cypher 25 queries', async () => {
    const store = openRelateStore(':memory:', { readOnly: false });
    store.querySync('CREATE (:Pokemon { slug: $slug, name: $name })', {
      slug: 'pichu',
      name: 'Pichu',
    });

    const rows = await store.query<{ slug: string; name: string }>(
      'MATCH (p:Pokemon { slug: $slug }) RETURN p.slug AS slug, p.name AS name',
      { slug: 'pichu' }
    );
    expect(rows).toEqual([{ slug: 'pichu', name: 'Pichu' }]);
  });

  it('fails fast with RelateWriteLockError on a second writable open', () => {
    const dbPath = makeTempDbPath();
    const writer = openRelateStore(dbPath, { readOnly: false });
    writer.querySync('CREATE (:Nature { slug: "adamant" })');
    writer.checkpoint();

    expect(() => openRelateStore(dbPath, { readOnly: false })).toThrow(RelateWriteLockError);
  });

  it('supports read-only GraphRunner queries and rejects writes on readOnly stores', async () => {
    const runner = createRelateGraphRunner(':memory:');
    await expect(
      runner.query('CREATE (:Pokemon { slug: "pikachu" })')
    ).rejects.toThrow();
  });
});
