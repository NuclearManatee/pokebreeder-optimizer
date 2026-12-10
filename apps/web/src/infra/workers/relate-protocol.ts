import type { ProgressEvent } from '@pokebreeder/core';

import type { SeedDescriptor } from '../opfsStreamer';

/** Message union between the page thread and the dedicated RelateDB worker. */
export type MainToWorker =
  | {
      type: 'boot';
      storageMode: 'opfs' | 'in-memory';
      seed: SeedDescriptor;
      /** manifest.database.seed.sha256: compared with the OPFS seed_hash marker. */
      manifestSeedSha256: string;
      /** manifest.database.seed.uncompressedSizeBytes: hard cap for the gzip output. */
      uncompressedSizeBytes: number;
      r2BaseUrl: string;
      forceSeedMismatch?: boolean;
    }
  | { type: 'query'; id: number; cypher: string; params?: Record<string, unknown> }
  | { type: 'clear' }
  | { type: 'pause' }
  | { type: 'close' }
  | { type: 'abort' };

export type WorkerToMain =
  | { type: 'progress'; event: ProgressEvent }
  | {
      type: 'ready';
      storageMode: 'opfs' | 'in-memory';
      seedHash12: string | null;
      hydrated: boolean;
      /** True when the DB was reused from a committed OPFS marker (no hydration pass). */
      cacheHit: boolean;
    }
  | { type: 'result'; id: number; rows: unknown[] }
  | { type: 'error'; id?: number; code: string; message: string }
  | { type: 'trap'; id?: number; message: string }
  | { type: 'cleared' }
  | {
      /** R2-B07a1-4: posted after an `abort` once the in-flight boot has fully unwound (`.part` removed, handles disposed). */
      type: 'aborted';
    }
  | { type: 'closed' };

/** Structural view of DedicatedWorkerGlobalScope without pulling the WebWorker lib into the DOM program. */
export interface WorkerScope {
  postMessage(message: WorkerToMain): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<MainToWorker>) => void): void;
}
