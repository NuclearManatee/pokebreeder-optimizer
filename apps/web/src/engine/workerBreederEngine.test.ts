// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, TERMINAL_PRESETS } from '@pokebreeder/core';
import { WorkerBreederEngine, type WorkerBreederEngineOptions } from './workerBreederEngine';
import type { EyesPreflightDeps } from '../infra/preflight';
import type { LockManagerLike } from '../infra/storageGuard';
import type { MainToWorker, WorkerToMain } from '../infra/workers/relate-protocol';

const SEED = {
  url: 'http://r2.test/db/pokedex-seed-000000000000.json.gz',
  filename: 'pokedex-seed-000000000000.json.gz',
  sizeBytes: 100,
  sha256: '0'.repeat(64),
  compression: 'gzip',
  uncompressedSizeBytes: 200,
  domainPerimeter: 'strict-gen9-scarlet-violet',
};
const manifest = { database: { seed: SEED } } as never;

function presetIr(): Parameters<WorkerBreederEngine['solveStructured']>[0] {
  const preset = TERMINAL_PRESETS.find((entry) => entry.id === 'squirtle-aqua-jet') ?? TERMINAL_PRESETS[0]!;
  return preset.ir;
}

/** Fake that answers on the real relate-protocol message union (worker side). */
class ProtocolFakeWorker {
  onmessage: ((event: MessageEvent<WorkerToMain>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: MainToWorker[] = [];
  storageMode: 'opfs' | 'in-memory' = 'opfs';
  cacheHit = false;
  failBootCode: string | null = null;
  queryDelayMs = 0;
  queryRows: unknown[] = [{ n: 1 }];
  /** Per-statement rows (overview aggregation); falls back to `queryRows`. */
  queryRowsFor: ((cypher: string) => unknown[]) | null = null;
  terminated = false;
  /** Bumps on every boot so an aborted boot's stale ready is never delivered. */
  private bootGeneration = 0;

  private emit(data: WorkerToMain, delayMs = 0): void {
    setTimeout(() => {
      this.onmessage?.(new MessageEvent('message', { data }));
    }, delayMs);
  }

  postMessage(message: MainToWorker): void {
    this.posted.push(message);
    if (message.type === 'boot') {
      const generation = ++this.bootGeneration;
      this.emit({ type: 'progress', event: { stage: 'seed_streaming', bytesLoaded: 1, bytesTotal: 2 } });
      if (this.failBootCode) {
        this.emit({ type: 'error', code: this.failBootCode, message: 'boot failed' }, 5);
      } else {
        setTimeout(() => {
          if (generation !== this.bootGeneration) return; // boot was aborted
          this.onmessage?.(
            new MessageEvent('message', {
              data: {
                type: 'ready',
                storageMode: this.storageMode,
                seedHash12: '000000000000',
                hydrated: !this.cacheHit,
                cacheHit: this.cacheHit,
              } satisfies WorkerToMain,
            })
          );
        }, 5);
      }
    } else if (message.type === 'query') {
      const rows = this.queryRowsFor ? this.queryRowsFor(message.cypher) : this.queryRows;
      this.emit({ type: 'result', id: message.id, rows }, this.queryDelayMs);
    } else if (message.type === 'clear') {
      this.emit({ type: 'cleared' });
    }
  }

  terminate(): void {
    this.terminated = true;
  }
}

/** Fake Web Locks manager: single holder, `ifAvailable` fails while held. */
class FakeLockManager implements LockManagerLike {
  held = false;
  releaseCount = 0;

  request(
    _name: string,
    _options: { ifAvailable: boolean },
    callback: (lock: unknown) => Promise<unknown> | unknown
  ): Promise<unknown> {
    if (this.held) {
      void callback(null);
      return Promise.resolve();
    }
    this.held = true;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    void (async () => {
      await callback({ name: _name, mode: 'exclusive' });
      this.held = false;
      this.releaseCount += 1;
    })();
    return gate.then(() => undefined);
  }
}

function opfsPreflightDeps(locks: FakeLockManager): EyesPreflightDeps {
  return {
    locks,
    probeOpfs: async () => ({ available: true }),
    estimate: async () => ({ quotaBytes: 1024 * 1024, usageBytes: 0 }),
  };
}

function makeEngine(
  worker: ProtocolFakeWorker,
  extra: Partial<WorkerBreederEngineOptions> = {}
): WorkerBreederEngine {
  return new WorkerBreederEngine({
    worker: worker as unknown as Worker,
    manifest,
    r2BaseUrl: 'http://r2.test',
    ...extra,
  });
}

describe('apps/web/src/engine · WorkerBreederEngine adapter', () => {
  it('propagates a pre-aborted AbortSignal into an ABORTED turn result', async () => {
    const engine = makeEngine(new ProtocolFakeWorker());
    const controller = new AbortController();
    controller.abort();
    const result = await engine.solveStructured(presetIr(), DEFAULT_SETTINGS, controller.signal);
    expect(result.kind).toBe('error');
    if (result.kind === 'error') expect(result.errorCode).toBe('ABORTED');
  });

  it('rejects a pending query mid-flight with ABORTED and tells the worker to abort', async () => {
    const worker = new ProtocolFakeWorker();
    worker.queryDelayMs = 100;
    const engine = makeEngine(worker);
    await engine.boot();
    const controller = new AbortController();
    const pending = engine.runReadOnlyCypher('RETURN 1 AS n', controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 25));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    expect(worker.posted.some((message) => message.type === 'abort')).toBe(true);
  });

  it('aborts an in-flight boot: posts abort to the worker, rejects ABORTED, and stays retryable', async () => {
    const worker = new ProtocolFakeWorker();
    const engine = makeEngine(worker);
    const controller = new AbortController();
    const pending = engine.boot(controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 1));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    expect(worker.posted.some((message) => message.type === 'abort')).toBe(true);

    // A retry must be possible after an abort (no stuck 'loading' state).
    worker.storageMode = 'in-memory';
    await engine.boot();
    const status = engine.getEyesRuntimeStatus();
    expect(status.state).toBe('ready');
    expect(status.storageMode).toBe('in-memory');
  });

  it('rejects boot and pending queries with WASM_TRAP when the worker errors', async () => {
    const worker = new ProtocolFakeWorker();
    worker.queryDelayMs = 50;
    const engine = makeEngine(worker);
    await engine.boot();
    const pending = engine.runReadOnlyCypher('RETURN 1 AS n');
    await new Promise((resolve) => setTimeout(resolve, 5));
    worker.onerror?.(new ErrorEvent('error', { message: 'worker crashed' }));

    await expect(pending).rejects.toMatchObject({ code: 'WASM_TRAP' });
    const status = engine.getEyesRuntimeStatus();
    expect(status.state).toBe('failed');
    expect(worker.terminated).toBe(true);

    // No stuck loading: the next call fails fast with the stored typed error.
    const result = await engine.solveStructured(presetIr(), DEFAULT_SETTINGS);
    expect(result.kind).toBe('error');
    if (result.kind === 'error') expect(result.errorCode).toBe('WASM_TRAP');
  });

  it('surfaces a boot-level worker error as a typed error instead of staying pending', async () => {
    const worker = new ProtocolFakeWorker();
    worker.failBootCode = 'R2_UNREACHABLE';
    const engine = makeEngine(worker);
    await expect(engine.bootMemory()).rejects.toMatchObject({ code: 'R2_UNREACHABLE' });
    const result = await engine.solveStructured(presetIr(), DEFAULT_SETTINGS);
    expect(result.kind).toBe('error');
    if (result.kind === 'error') expect(result.errorCode).toBe('R2_UNREACHABLE');
    const status = engine.getEyesRuntimeStatus();
    expect(status.state).toBe('failed');
  });

  it('fails typed and fast when no R2 base URL is configured (no stuck loading)', async () => {
    const engine = new WorkerBreederEngine({ worker: new ProtocolFakeWorker() as unknown as Worker, manifest });
    await expect(engine.bootMemory()).rejects.toMatchObject({ code: 'R2_UNREACHABLE' });
    const result = await engine.solveStructured(presetIr(), DEFAULT_SETTINGS);
    expect(result.kind).toBe('error');
    if (result.kind === 'error') expect(result.errorCode).toBe('R2_UNREACHABLE');
    expect(engine.getEyesRuntimeStatus().state).toBe('failed');
  });

  it('never boots the seed implicitly: an ejected engine refuses solve, Cypher and overview', async () => {
    const worker = new ProtocolFakeWorker();
    const engine = makeEngine(worker);

    const result = await engine.solveStructured(presetIr(), DEFAULT_SETTINGS);
    expect(result.kind).toBe('error');
    if (result.kind === 'error') expect(result.message).toMatch(/MEMORY is ejected/);
    await expect(engine.runReadOnlyCypher('RETURN 1 AS n')).rejects.toMatchObject({ code: 'MEMORY_EJECTED' });
    await expect(engine.getMemoryOverview()).rejects.toMatchObject({ code: 'MEMORY_EJECTED' });

    expect(worker.posted.filter((message) => message.type === 'boot')).toHaveLength(0);
    expect(engine.getEyesRuntimeStatus().state).toBe('idle');
  });

  it('after an explicit MEMORY boot, queries run and a cache clear ejects them again', async () => {
    const worker = new ProtocolFakeWorker();
    const engine = makeEngine(worker);
    await engine.bootMemory();
    expect(await engine.runReadOnlyCypher('RETURN 1 AS n')).toEqual([{ n: 1 }]);

    await engine.clearAllCache();
    await expect(engine.runReadOnlyCypher('RETURN 1 AS n')).rejects.toMatchObject({ code: 'MEMORY_EJECTED' });
    expect(worker.posted.filter((message) => message.type === 'boot')).toHaveLength(1);
  });

  it('getMemoryOverview runs three fixed aggregations and returns a bounded Egg Group overview', async () => {
    const worker = new ProtocolFakeWorker();
    worker.queryRowsFor = (cypher) => {
      if (cypher.includes('EggGroup) RETURN')) {
        return [
          { slug: 'monster', name: 'Monster' },
          { slug: 'water1', name: 'Water 1' },
        ];
      }
      if (cypher.includes('AS family')) {
        return [
          { family: 'charmander', slug: 'monster' },
          { family: 'charmander', slug: 'water1' },
          { family: 'squirtle', slug: 'water1' },
        ];
      }
      return [
        { a: 'monster', b: 'water1', families: 4 },
        { a: 'water1', b: 'monster', families: 4 },
      ];
    };
    const engine = makeEngine(worker);
    await engine.bootMemory();

    const overview = await engine.getMemoryOverview();
    expect(overview.nodes.map((node) => node.label)).toEqual(['Monster', 'Water 1']);
    expect(overview.links).toEqual([
      { id: 'egg-link:monster:water1', source: 'egg-group:monster', target: 'egg-group:water1', families: 4 },
    ]);
    expect(overview.familyToEggGroups.get('charmander')).toEqual(['monster', 'water1']);
    expect(overview.familyToEggGroups.get('squirtle')).toEqual(['water1']);
    const queries = worker.posted.filter((message) => message.type === 'query');
    expect(queries).toHaveLength(3);
    expect(queries.every((message) => message.type === 'query' && !/CREATE|DELETE|SET /.test(message.cypher))).toBe(true);
  });

  it('degrades the family associations (not the whole overview) when the membership query fails', async () => {
    const worker = new ProtocolFakeWorker();
    worker.queryRowsFor = (cypher) => {
      if (cypher.includes('EggGroup) RETURN')) {
        return [
          { slug: 'monster', name: 'Monster' },
          { slug: 'water1', name: 'Water 1' },
        ];
      }
      if (cypher.includes('AS family')) throw new Error('membership unavailable');
      return [
        { a: 'monster', b: 'water1', families: 4 },
        { a: 'water1', b: 'monster', families: 4 },
      ];
    };
    const engine = makeEngine(worker);
    await engine.bootMemory();

    const overview = await engine.getMemoryOverview();
    expect(overview.nodes.map((node) => node.label)).toEqual(['Monster', 'Water 1']);
    expect(overview.links).toHaveLength(1);
    expect(overview.familyToEggGroups.size).toBe(0);
  });

  it('exposes storageMode, preflight warnings, engine kind and cacheHit to the UI', async () => {
    const worker = new ProtocolFakeWorker();
    worker.cacheHit = true;
    worker.storageMode = 'opfs';
    const engine = makeEngine(worker, { preflightDeps: opfsPreflightDeps(new FakeLockManager()) });
    await engine.boot();

    const status = engine.getEyesRuntimeStatus();
    expect(status.engineKind).toBe('worker');
    expect(status.storageMode).toBe('opfs');
    expect(status.cacheHit).toBe(true);
    expect(status.state).toBe('ready');
    expect(status.preflightWarnings).not.toContain('MULTI_TAB_DETECTED');

    // Degraded default (jsdom: no Web Locks API) surfaces the warning set.
    const degradedWorker = new ProtocolFakeWorker();
    degradedWorker.storageMode = 'in-memory';
    const degraded = makeEngine(degradedWorker);
    await degraded.boot();
    const degradedStatus = degraded.getEyesRuntimeStatus();
    expect(degradedStatus.storageMode).toBe('in-memory');
    expect(degradedStatus.preflightWarnings).toContain('LOCKS_UNAVAILABLE');
    const events: { stage: string; message?: string }[] = [];
    const unsub = degraded.subscribeProgress((ev) => events.push(ev as { stage: string; message?: string }));
    await degraded.clearAllCache();
    await degraded.boot();
    unsub();
    expect(events.some((ev) => ev.stage === 'ready' && /EPHEMERAL RAM STORE/i.test(ev.message ?? ''))).toBe(true);
  });

  it('releases the storage lock on clearAllCache so the next boot re-acquires instead of self-degrading', async () => {
    const locks = new FakeLockManager();
    const worker = new ProtocolFakeWorker();
    const engine = makeEngine(worker, { preflightDeps: opfsPreflightDeps(locks) });
    await engine.boot();
    expect(locks.held).toBe(true);

    await engine.clearAllCache();
    expect(locks.releaseCount).toBe(1);

    await engine.boot();
    const status = engine.getEyesRuntimeStatus();
    expect(status.storageMode).toBe('opfs');
    expect(status.preflightWarnings).not.toContain('MULTI_TAB_DETECTED');
  });

  it('maps worker error codes to typed EngineErrorCode', async () => {
    const worker = new ProtocolFakeWorker();
    worker.failBootCode = 'WASM_TRAP';
    const engine = makeEngine(worker);
    await engine.bootMemory().catch(() => {});
    const result = await engine.solveStructured(presetIr(), DEFAULT_SETTINGS);
    expect(result.kind).toBe('error');
    if (result.kind === 'error') expect(result.errorCode).toBe('WASM_TRAP');
  });

  it('measures compile/db/solve timings instead of reporting fabricated constants', async () => {
    const worker = new ProtocolFakeWorker();
    worker.queryDelayMs = 25;
    worker.queryRows = [];
    const engine = makeEngine(worker);
    await engine.bootMemory();
    const result = await engine.solveStructured(presetIr(), DEFAULT_SETTINGS);
    expect(['solved', 'empty']).toContain(result.kind);
    if (result.kind === 'solved' || result.kind === 'empty') {
      const { timingsMs } = result.trace;
      expect(timingsMs.db).toBeGreaterThanOrEqual(20);
      expect(timingsMs.compile).toBeGreaterThanOrEqual(0);
      expect(timingsMs.solve).toBeGreaterThanOrEqual(0);
      // The old fabricated trace was exactly { compile: 2, db: 4, solve: 1 }.
      expect(timingsMs).not.toEqual({ compile: 2, db: 4, solve: 1 });
    }
  });

  it('forwards ProgressBus events from the worker', async () => {
    const engine = makeEngine(new ProtocolFakeWorker());
    const events: { stage: string }[] = [];
    const unsub = engine.subscribeProgress((ev) => events.push(ev as { stage: string }));
    await engine.boot();
    unsub();
    expect(events.some((ev) => ev.stage === 'seed_streaming')).toBe(true);
  });

  it('clearAllCache delegates to the worker clear path', async () => {
    const worker = new ProtocolFakeWorker();
    const engine = makeEngine(worker);
    await engine.boot();
    await engine.clearAllCache();
    expect(worker.posted.some((message) => message.type === 'clear')).toBe(true);
  });

  it('runReadOnlyCypher returns worker rows and rejects writes', async () => {
    const engine = makeEngine(new ProtocolFakeWorker());
    await engine.boot();
    const rows = await engine.runReadOnlyCypher('RETURN 1 AS n');
    expect(rows).toEqual([{ n: 1 }]);
    await expect(engine.runReadOnlyCypher('CREATE (n)')).rejects.toBeTruthy();
  });
});
