import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  readSeedCacheState,
  streamSeed,
  streamSeedIntoMemory,
  verifySeedBytes,
  type PartFile,
  type SeedDescriptor,
  type SeedStreamDeps,
} from './opfsStreamer';

const PAYLOAD = new Uint8Array([0x1f, 0x8b, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
const SHA = createHash('sha256').update(PAYLOAD).digest('hex');

function seed(overrides: Partial<SeedDescriptor> = {}): SeedDescriptor {
  return {
    url: 'https://r2.test/db/pokedex-seed-0123456789ab.json.gz',
    filename: 'pokedex-seed-0123456789ab.json.gz',
    sizeBytes: PAYLOAD.length,
    sha256: SHA,
    ...overrides,
  };
}

function memoryPart(initial: Uint8Array = new Uint8Array()): PartFile & { snapshot(): Uint8Array } {
  let data = new Uint8Array(initial);
  return {
    size: async () => data.length,
    read: async (offset, length) => data.slice(offset, offset + length),
    write: async (offset, bytes) => {
      if (offset + bytes.length > data.length) {
        const next = new Uint8Array(offset + bytes.length);
        next.set(data);
        data = next;
      }
      data.set(bytes, offset);
    },
    flush: async () => {},
    truncate: async (size) => {
      data = data.slice(0, size);
    },
    close: async () => {},
    snapshot: () => data,
  };
}

function sha256Factory() {
  return () => {
    const hash = createHash('sha256');
    return { update: (bytes: Uint8Array) => hash.update(bytes), digest: () => hash.digest('hex') };
  };
}

function deps(overrides: Partial<SeedStreamDeps> = {}): SeedStreamDeps & {
  promoted: string | null;
  removed: string[];
} {
  const state = { promoted: null as string | null, removed: [] as string[] };
  return {
    head: async () => ({ url: seed().url, etag: '"etag-1"', sizeBytes: PAYLOAD.length, acceptRangesBytes: true }),
    fetchRange: async () => ({ response: new Response(PAYLOAD, { status: 206 }), restarted: false }),
    openPart: async () => memoryPart(),
    createSha256: sha256Factory(),
    promote: async (_part, ready) => {
      state.promoted = ready;
    },
    remove: async (name) => {
      state.removed.push(name);
    },
    ...overrides,
    get promoted() {
      return state.promoted;
    },
    get removed() {
      return state.removed;
    },
  };
}

describe('streamSeed', () => {
  it('streams a fresh seed, verifies it and promotes .part to .ready', async () => {
    const d = deps();
    const progress: number[] = [];
    d.progress = (p) => progress.push(p.bytesLoaded);
    await expect(streamSeed(seed(), d)).resolves.toEqual({ resumedFrom: 0, bytes: PAYLOAD.length });
    expect(d.promoted).toBe(seed().filename);
    expect(progress.at(-1)).toBe(PAYLOAD.length);
  });

  it('resumes from the persisted offset and re-hashes existing bytes', async () => {
    const offsets: number[] = [];
    const d = deps({
      openPart: async () => memoryPart(PAYLOAD.slice(0, 4)),
      fetchRange: async (_url, options) => {
        offsets.push(options.offset);
        return { response: new Response(PAYLOAD.slice(options.offset), { status: 206 }), restarted: false };
      },
    });
    await expect(streamSeed(seed(), d)).resolves.toEqual({ resumedFrom: 4, bytes: PAYLOAD.length });
    expect(offsets).toEqual([4]);
    expect(d.promoted).toBe(seed().filename);
  });

  it('a complete .part skips the network and is verified directly', async () => {
    const fetchRange = async () => {
      throw new Error('must not fetch');
    };
    const d = deps({ openPart: async () => memoryPart(PAYLOAD), fetchRange });
    await expect(streamSeed(seed(), d)).resolves.toEqual({ resumedFrom: PAYLOAD.length, bytes: PAYLOAD.length });
    expect(d.promoted).toBe(seed().filename);
  });

  it('an oversized .part is truncated and restarted', async () => {
    const truncates: number[] = [];
    const part = memoryPart(new Uint8Array(PAYLOAD.length + 5));
    const truncate = part.truncate;
    part.truncate = async (size) => {
      truncates.push(size);
      await truncate(size);
    };
    const d = deps({ openPart: async () => part });
    await streamSeed(seed(), d);
    expect(truncates[0]).toBe(0);
    expect(part.snapshot()).toEqual(PAYLOAD);
  });

  it('restarts from zero when the ETag changed (HTTP 200)', async () => {
    const truncates: number[] = [];
    const part = memoryPart(new Uint8Array([9, 9, 9, 9]));
    const truncate = part.truncate;
    part.truncate = async (size) => {
      truncates.push(size);
      await truncate(size);
    };
    const d = deps({
      openPart: async () => part,
      fetchRange: async () => ({ response: new Response(PAYLOAD, { status: 200 }), restarted: true }),
    });
    await streamSeed(seed(), d);
    expect(truncates).toEqual([0]);
    expect(part.snapshot()).toEqual(PAYLOAD);
  });

  it('retries a cleanly ended but short body instead of deleting the part', async () => {
    const offsets: number[] = [];
    const d = deps({
      fetchRange: async (_url, options) => {
        offsets.push(options.offset);
        const body = offsets.length === 1 ? PAYLOAD.slice(0, 5) : PAYLOAD.slice(options.offset);
        return { response: new Response(body, { status: 206 }), restarted: false };
      },
    });
    await streamSeed(seed(), d);
    expect(offsets).toEqual([0, 5]);
    expect(d.promoted).toBe(seed().filename);
  });

  it('restarts when a 206 returns the wrong Content-Range', async () => {
    const offsets: number[] = [];
    const d = deps({
      openPart: async () => memoryPart(PAYLOAD.slice(0, 4)),
      fetchRange: async (_url, options) => {
        offsets.push(options.offset);
        if (offsets.length === 1) {
          return {
            response: new Response(PAYLOAD.slice(0, 4), {
              status: 206,
              headers: { 'content-range': `bytes 0-3/${PAYLOAD.length}` },
            }),
            restarted: false,
          };
        }
        return { response: new Response(PAYLOAD, { status: 206 }), restarted: false };
      },
    });
    await streamSeed(seed(), d);
    expect(offsets).toEqual([4, 0]);
    expect(d.promoted).toBe(seed().filename);
  });

  it('rejects and deletes .part on SHA-256 mismatch', async () => {
    const d = deps();
    await expect(streamSeed(seed({ sha256: 'f'.repeat(64) }), d)).rejects.toMatchObject({ code: 'SEED_INTEGRITY' });
    expect(d.promoted).toBeNull();
    expect(d.removed).toEqual([`${seed().filename}.part`]);
  });

  it('rejects on size mismatch before promoting', async () => {
    const d = deps();
    await expect(streamSeed(seed({ sizeBytes: PAYLOAD.length + 5 }), d)).rejects.toMatchObject({ code: 'SEED_INTEGRITY' });
    expect(d.promoted).toBeNull();
  });

  it('rejects non-gzip magic', async () => {
    const bad = new Uint8Array([0x50, 0x4b, 1, 2, 3]);
    const d = deps({
      fetchRange: async () => ({ response: new Response(bad, { status: 206 }), restarted: false }),
    });
    await expect(
      streamSeed(seed({ sizeBytes: bad.length, sha256: createHash('sha256').update(bad).digest('hex') }), d),
    ).rejects.toMatchObject({ code: 'SEED_INTEGRITY' });
  });

  it('resumes after a mid-stream network drop without refetching from zero', async () => {
    const offsets: number[] = [];
    const d = deps({
      fetchRange: async (_url, options) => {
        offsets.push(options.offset);
        if (offsets.length === 1) {
          let sent = false;
          const body = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (!sent) {
                sent = true;
                controller.enqueue(PAYLOAD.slice(0, 3));
              } else {
                controller.error(new Error('connection reset'));
              }
            },
          });
          return { response: new Response(body, { status: 206 }), restarted: false };
        }
        return { response: new Response(PAYLOAD.slice(options.offset), { status: 206 }), restarted: false };
      },
    });
    await streamSeed(seed(), d);
    expect(offsets[1]).toBe(3);
    expect(d.promoted).toBe(seed().filename);
  });

  it('aborts cleanly and deletes .part', async () => {
    const controller = new AbortController();
    controller.abort();
    const d = deps({ signal: controller.signal });
    await expect(streamSeed(seed(), d)).rejects.toMatchObject({ code: 'ABORTED' });
    expect(d.removed).toEqual([`${seed().filename}.part`]);
  });

  it('pauses after a chunk while keeping .part for resume', async () => {
    const part = memoryPart();
    const d = deps({ openPart: async () => part, pause: { requested: true } });
    await expect(streamSeed(seed(), d)).rejects.toMatchObject({ code: 'PAUSED' });
    expect(d.removed).toEqual([]);
    expect(part.snapshot().length).toBeGreaterThan(0);
  });

  it('runs the pause cleanup exactly once (R2-B07a1-12: fail() never re-enters)', async () => {
    let closes = 0;
    const part = memoryPart();
    const counted: PartFile = { ...part, close: async () => { closes += 1; } };
    const d = deps({ openPart: async () => counted, pause: { requested: true } });
    await expect(streamSeed(seed(), d)).rejects.toMatchObject({ code: 'PAUSED' });
    expect(closes).toBe(1);
    expect(d.removed).toEqual([]);
  });

  it('removes the .part exactly once on a mid-stream abort (R2-B07a1-12)', async () => {
    const controller = new AbortController();
    const d = deps({
      signal: controller.signal,
      fetchRange: async () => ({
        response: new Response(
          new ReadableStream<Uint8Array>({
            pull(controllerStream) {
              controllerStream.enqueue(PAYLOAD.slice(0, 3));
            },
          }),
          { status: 206 },
        ),
        restarted: false,
      }),
      progress: () => controller.abort(),
    });
    await expect(streamSeed(seed(), d)).rejects.toMatchObject({ code: 'ABORTED' });
    expect(d.removed).toEqual([`${seed().filename}.part`]);
  });

  it('requires ETag and range support', async () => {
    const noEtag = deps({ head: async () => ({ url: '', etag: null, sizeBytes: 1, acceptRangesBytes: true }) });
    await expect(streamSeed(seed(), noEtag)).rejects.toMatchObject({ code: 'RANGE_UNSUPPORTED' });
    const noRange = deps({ head: async () => ({ url: '', etag: '"x"', sizeBytes: 1, acceptRangesBytes: false }) });
    await expect(streamSeed(seed(), noRange)).rejects.toMatchObject({ code: 'RANGE_UNSUPPORTED' });
  });
});

describe('verifySeedBytes', () => {
  it('accepts a complete verified buffer', async () => {
    await expect(verifySeedBytes(PAYLOAD, seed(), sha256Factory())).resolves.toBeUndefined();
  });

  it('rejects size, magic and hash mismatches', async () => {
    await expect(verifySeedBytes(PAYLOAD.slice(1), seed(), sha256Factory())).rejects.toMatchObject({
      code: 'SEED_INTEGRITY',
    });
    await expect(
      verifySeedBytes(new Uint8Array([1, 2, 3]), seed({ sizeBytes: 3 }), sha256Factory()),
    ).rejects.toMatchObject({ code: 'SEED_INTEGRITY' });
    await expect(verifySeedBytes(PAYLOAD, seed({ sha256: 'f'.repeat(64) }), sha256Factory())).rejects.toMatchObject({
      code: 'SEED_INTEGRITY',
    });
  });
});

describe('streamSeedIntoMemory (B07a1-M3 / R2-B07a1-7)', () => {
  function chunkedResponse(chunks: Uint8Array[]): Response {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    return new Response(body, { status: 200 });
  }

  it('streams the body into memory and emits cumulative progress', async () => {
    const progress: Array<{ bytesLoaded: number; bytesTotal: number }> = [];
    const bytes = await streamSeedIntoMemory(seed(), {
      fetch: (async () => chunkedResponse([PAYLOAD.slice(0, 6), PAYLOAD.slice(6)])) as unknown as typeof fetch,
      progress: (p) => progress.push({ bytesLoaded: p.bytesLoaded, bytesTotal: p.bytesTotal }),
    });
    expect(bytes).toEqual(PAYLOAD);
    expect(progress).toEqual([
      { bytesLoaded: 6, bytesTotal: PAYLOAD.length },
      { bytesLoaded: PAYLOAD.length, bytesTotal: PAYLOAD.length },
    ]);
  });

  it('rejects a non-OK response as R2_UNREACHABLE', async () => {
    await expect(
      streamSeedIntoMemory(seed(), { fetch: (async () => new Response('nope', { status: 502 })) as unknown as typeof fetch }),
    ).rejects.toMatchObject({ code: 'R2_UNREACHABLE' });
  });

  it('enforces the transfer-time size cap mid-stream', async () => {
    await expect(
      streamSeedIntoMemory(seed({ sizeBytes: PAYLOAD.length - 1 }), {
        fetch: (async () => chunkedResponse([PAYLOAD])) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'SEED_INTEGRITY' });
  });

  it('honours abort between chunks and cancels the reader', async () => {
    const controller = new AbortController();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controllerStream) {
        controllerStream.enqueue(PAYLOAD.slice(0, 4));
        controllerStream.enqueue(PAYLOAD.slice(4));
        controllerStream.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(
      streamSeedIntoMemory(seed(), {
        fetch: (async () => new Response(body, { status: 200 })) as unknown as typeof fetch,
        signal: controller.signal,
        progress: () => controller.abort(),
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect(cancelled).toBe(true);
  });

  it('falls back to arrayBuffer when the body stream is absent', async () => {
    const bytes = await streamSeedIntoMemory(seed(), {
      fetch: (async () => new Response(null, { status: 200 })) as unknown as typeof fetch,
    });
    expect(bytes.length).toBe(0);
  });
});

describe('readSeedCacheState (R2-B07a1-4)', () => {
  function fakeRoot(seedEntries: Record<string, number>): FileSystemDirectoryHandle {
    const seedDir = {
      async *[Symbol.asyncIterator]() {
        for (const [name, size] of Object.entries(seedEntries)) {
          yield [name, { kind: 'file', getFile: async () => ({ size }) }] as unknown as FileSystemHandle;
        }
      },
    } as unknown as FileSystemDirectoryHandle;
    const metaDir = {
      getFileHandle: async () => {
        throw new DOMException('not found', 'NotFoundError');
      },
    } as unknown as FileSystemDirectoryHandle;
    return {
      getDirectoryHandle: async (name: string, options?: { create?: boolean }) => {
        if (name === 'pokedex-seed') return seedDir;
        if (name === 'pokedex-meta') return metaDir;
        throw new DOMException('not found', 'NotFoundError');
      },
    } as unknown as FileSystemDirectoryHandle;
  }

  it('counts a zero-byte .part as existing, not as absent', async () => {
    const state = await readSeedCacheState(fakeRoot({ [`${seed().filename}.part`]: 0 }), seed().filename);
    expect(state.partExists).toBe(true);
    expect(state.partBytes).toBe(0);
    expect(state.ready).toBe(false);
    expect(state.orphans).toBe(0);
  });

  it('still reports partExists: false without a .part and counts foreign orphans', async () => {
    const state = await readSeedCacheState(
      fakeRoot({ [seed().filename]: 100, 'pokedex-seed-ffffffffffff.json.gz.part': 5 }),
      seed().filename,
    );
    expect(state.partExists).toBe(false);
    expect(state.ready).toBe(true);
    expect(state.orphans).toBe(1);
  });

  it('excludes GGUF model files (.ready and .part) from the seed orphan count (R2-B07a2-14)', async () => {
    const state = await readSeedCacheState(
      fakeRoot({
        [seed().filename]: 100,
        'brain-q4_k_m-abcdef123456.gguf': 500,
        'brain-q4_k_m-abcdef123456.gguf.part': 50,
        'brain-q3_k_m-0987654321ff.gguf.part': 7,
      }),
      seed().filename,
    );
    // The Brain worker streams its own GGUFs into SEED_DIR; they are owned by
    // the model lifecycle (purgeStaleGgufFiles / Clear Brain Cache), not by
    // the seed orphan gate.
    expect(state.orphans).toBe(0);
  });
});
