// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@pokebreeder/core';
import { WorkerBreederEngine } from './workerBreederEngine';

class FakeWorker {
  onmessage: ((event: MessageEvent<any>) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  posted: any[] = [];
  mode: 'ok' | 'error' = 'ok';

  postMessage(message: any): void {
    this.posted.push(message);
    if (message.type === 'boot') {
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'progress', event: { stage: 'seed_streaming', bytesLoaded: 1, bytesTotal: 2 } } }));
      }, 0);
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'ready', storageMode: 'in-memory', seedHash12: 'abc', hydrated: true, cacheHit: true } }));
      }, 10);
    } else if (message.type === 'query') {
      setTimeout(() => {
        if (this.mode === 'error') {
          this.onmessage?.(new MessageEvent('message', { data: { type: 'error', id: message.id, code: 'WASM_TRAP', message: 'boom' } }));
        } else {
          this.onmessage?.(new MessageEvent('message', { data: { type: 'result', id: message.id, rows: [{ n: 1 }] } }));
        }
      }, 0);
    } else if (message.type === 'clear') {
      setTimeout(() => {
        this.onmessage?.(new MessageEvent('message', { data: { type: 'cleared' } }));
      }, 0);
    }
  }

  terminate(): void {}
}

describe('apps/web/src/engine · WorkerBreederEngine adapter', () => {
  it('propagates AbortSignal into an ABORTED turn result', async () => {
    const worker = new FakeWorker();
    const manifest = {
  database: { seed: { url: 'x', filename: 'pokedex-seed-000000000000.json.gz', sizeBytes: 100, sha256: '0'.repeat(64), compression: 'gzip', uncompressedSizeBytes: 200, domainPerimeter: 'strict-gen9-scarlet-violet' } },
} as any;
const engine = new WorkerBreederEngine({ worker: worker as any, manifest, r2BaseUrl: 'http://r2.test' });
    const ac = new AbortController();
    ac.abort();
    const result = await engine.solveStructured((engine.getPresets()[0]?.ir ?? {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: {},
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    }) as any, DEFAULT_SETTINGS, ac.signal);
    expect(result.kind).toBe('error');
    if (result.kind === 'error') expect(result.errorCode).toBe('ABORTED');
  });

  it('maps worker error codes to typed EngineErrorCode', async () => {
    const worker = new FakeWorker();
    worker.mode = 'error';
    const manifest = {
  database: { seed: { url: 'x', filename: 'pokedex-seed-000000000000.json.gz', sizeBytes: 100, sha256: '0'.repeat(64), compression: 'gzip', uncompressedSizeBytes: 200, domainPerimeter: 'strict-gen9-scarlet-violet' } },
} as any;
const engine = new WorkerBreederEngine({ worker: worker as any, manifest, r2BaseUrl: 'http://r2.test' });
    // trigger boot
    await engine.boot();
    const presetIr = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      entities: { targetPokemon: 'squirtle', move: 'aqua-jet' },
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    } as any;
    const result = await engine.solveStructured(presetIr, DEFAULT_SETTINGS);
    expect(result.kind).toBe('error');
    if (result.kind === 'error') expect(result.errorCode).toBe('WASM_TRAP');
  });

  it('forwards ProgressBus events from the worker', async () => {
    const worker = new FakeWorker();
    const manifest = {
  database: { seed: { url: 'x', filename: 'pokedex-seed-000000000000.json.gz', sizeBytes: 100, sha256: '0'.repeat(64), compression: 'gzip', uncompressedSizeBytes: 200, domainPerimeter: 'strict-gen9-scarlet-violet' } },
} as any;
const engine = new WorkerBreederEngine({ worker: worker as any, manifest, r2BaseUrl: 'http://r2.test' });
    const events: any[] = [];
    const unsub = engine.subscribeProgress((ev) => events.push(ev));
    await engine.boot();
    unsub();
    expect(events.some((e) => e.stage === 'seed_streaming')).toBe(true);
  });

  it('clearAllCache delegates to the worker clear path', async () => {
    const worker = new FakeWorker();
    const manifest = {
  database: { seed: { url: 'x', filename: 'pokedex-seed-000000000000.json.gz', sizeBytes: 100, sha256: '0'.repeat(64), compression: 'gzip', uncompressedSizeBytes: 200, domainPerimeter: 'strict-gen9-scarlet-violet' } },
} as any;
const engine = new WorkerBreederEngine({ worker: worker as any, manifest, r2BaseUrl: 'http://r2.test' });
    await engine.boot();
    await engine.clearAllCache();
    expect(worker.posted.some((m) => m.type === 'clear')).toBe(true);
  });

  it('runReadOnlyCypher returns worker rows and rejects writes', async () => {
    const worker = new FakeWorker();
    const manifest = {
  database: { seed: { url: 'x', filename: 'pokedex-seed-000000000000.json.gz', sizeBytes: 100, sha256: '0'.repeat(64), compression: 'gzip', uncompressedSizeBytes: 200, domainPerimeter: 'strict-gen9-scarlet-violet' } },
} as any;
const engine = new WorkerBreederEngine({ worker: worker as any, manifest, r2BaseUrl: 'http://r2.test' });
    await engine.boot();
    const rows = await engine.runReadOnlyCypher('RETURN 1 AS n');
    expect(rows).toEqual([{ n: 1 }]);
    await expect(engine.runReadOnlyCypher('CREATE (n)')).rejects.toBeTruthy();
  });
});