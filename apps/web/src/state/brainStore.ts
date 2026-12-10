import { useSyncExternalStore } from 'react';

import type { ProgressEvent } from '@pokebreeder/core';

import type { BrainLlmPort, BrainGenerationRequest } from '../engine/workerBreederEngine';
import type { BootCapabilities as PlatformBootCapabilities, BrainExecutionProfile } from '../infra/types';
import type { Manifest, ModelVariant } from '../infra/manifest';
import { loadManifest } from '../infra/manifest';
import { preflightBrain, type BrainPreflightDeps } from '../infra/preflight';
import { probeBootCapabilities as probePlatformCapabilities } from '../infra/preflight';
import { resolveDeviceTier } from '../infra/tiering';
import { resolveCrashSentinel } from '../infra/crashSentinel';
import { InfraError, toInfraError } from '../infra/errors';
import type { MainToBrainWorker, BrainWorkerToMain } from '../infra/workers/wllama.protocol';

export type BrainTier = 'silly' | 'plus';

export type BrainStatus =
  | 'ejected'
  | 'preflight'
  | 'downloading'
  | 'resumable'
  | 'warming'
  | 'online'
  | 'safe-guard'
  | 'error';

export interface BrainProgressState {
  bytesLoaded: number;
  bytesTotal: number;
  bytesPerSecond: number | null;
  etaSeconds: number | null;
  phase: string | null;
}

export interface BrainState {
  tier: BrainTier;
  status: BrainStatus;
  profile: BrainExecutionProfile | null;
  progress: BrainProgressState | null;
  previousCrash: boolean;
  error: { code: string; message: string } | null;
  notice: string | null;
  streamingText: string;
  inferring: boolean;
}

export interface BrainStoreDeps {
  workerFactory?: () => Worker;
  preflight?: typeof preflightBrain;
  capabilities?: PlatformBootCapabilities;
  manifest?: Manifest;
  loadManifest?: typeof loadManifest;
  r2BaseUrl?: string;
  sessionStorage?: Storage | null;
  localStorage?: Storage | null;
  estimate?: BrainPreflightDeps['estimate'];
  readCacheState?: BrainPreflightDeps['readCacheState'];
  root?: unknown;
}

const INITIAL_STATE: BrainState = {
  tier: 'plus',
  status: 'ejected',
  profile: null,
  progress: null,
  previousCrash: false,
  error: null,
  notice: null,
  streamingText: '',
  inferring: false,
};

/**
 * Model variant resolution (R2-DELTA-1 / domain-infra-wasm-r2 §3.1): the
 * default is always the tier's `Q4_K_M`. Only the explicit SAFE_GUARD
 * experimental opt-in (TECH-LEAD #16 — Q3 is never the default) selects
 * `Q3_K_M` when the manifest carries it, falling back to Q4_K_M otherwise.
 */
export function resolveTierVariant(
  manifest: Manifest,
  tier: BrainTier,
  options: { optIn?: boolean } = {},
): ModelVariant {
  if (options.optIn) {
    const q3 = manifest.models.brain_plus.variants.q3_k_m;
    if (q3) return q3;
  }
  return tier === 'silly'
    ? manifest.models.silly_brain.variants.q4_k_m
    : manifest.models.brain_plus.variants.q4_k_m;
}

function safeSessionStorage(): Storage | null {
  try {
    if (typeof sessionStorage !== 'undefined') return sessionStorage;
  } catch {
    /* ignore */
  }
  return null;
}

function safeLocalStorage(): Storage | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* ignore */
  }
  return null;
}

/** `?safeguard=1` is the existing LOCAL-TEST-LAB/dev override (see boot-capabilities.ts). */
function readSafeguardFlag(): boolean {
  try {
    if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
      return new URLSearchParams(window.location.search).get('safeguard') === '1';
    }
  } catch {
    /* opaque origin */
  }
  return false;
}

/** `?r2=<origin>` points a dev server at the loopback pilot origin (D7). */
function normalizeOrigin(value: string): string {
  return value.replace(/\/+$/, '');
}

/**
 * The URL-driven override is restricted to loopback: a crafted
 * `?r2=https://attacker.tld` link must never re-point a production build at a
 * foreign manifest/GGUF (the public bundle carries contract_version, so parity
 * alone cannot stop a forged manifest).
 */
export function isLoopbackOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]' || url.hostname === '::1';
  } catch {
    return false;
  }
}

function readQueryR2BaseUrl(): string | undefined {
  try {
    if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
      const value = new URLSearchParams(window.location.search).get('r2');
      if (value && isLoopbackOrigin(value)) return normalizeOrigin(value);
    }
  } catch {
    /* opaque origin */
  }
  return undefined;
}

/**
 * Model origin precedence: explicit constructor dep, injected runtime override
 * (`globalThis.__POKEBREEDER_R2_URL__`, only settable by script/E2E init, never
 * by a URL), loopback-only `?r2=` dev override, then VITE_R2_PUBLIC_URL.
 */
export function resolveR2BaseUrl(explicit?: string): string | undefined {
  if (explicit) return normalizeOrigin(explicit);
  const runtime = (globalThis as { __POKEBREEDER_R2_URL__?: string }).__POKEBREEDER_R2_URL__;
  if (runtime) return normalizeOrigin(runtime);
  const fromQuery = readQueryR2BaseUrl();
  if (fromQuery) return fromQuery;
  try {
    return (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_R2_PUBLIC_URL;
  } catch {
    return undefined;
  }
}

interface PendingInference {
  resolve: (text: string) => void;
  reject: (err: Error) => void;
  onToken?: (chunk: string) => void;
  removeAbort?: () => void;
  /** R2-DELTA-14: per-request stream buffer — concurrent turns never interleave. */
  text: string;
}

/**
 * Brain lifecycle store (D2): lazy wllama worker activation, tier switch with OPFS
 * purge notice, Mobile Guard / Crash-Sentinel state, AbortController per turn and
 * the BrainLlmPort consumed by WorkerBreederEngine.
 */
export class BrainStore {
  private state: BrainState = { ...INITIAL_STATE };
  private readonly listeners = new Set<() => void>();
  private readonly deps: BrainStoreDeps;

  private worker: Worker | null = null;
  private pending = new Map<number, PendingInference>();
  private nextInferenceId = 0;
  /** R2-DELTA-14: in-flight inference ids; `inferring` is derived from this. */
  private readonly inFlight = new Set<number>();
  private lastProgressSample: { at: number; loaded: number } | null = null;

  constructor(deps: BrainStoreDeps = {}) {
    this.deps = deps;
  }

  // -- store plumbing ------------------------------------------------------

  getSnapshot = (): BrainState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(patch: Partial<BrainState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  /** R2-DELTA-14: `inferring` reflects every in-flight inference, not the last one. */
  private syncInferring(): void {
    this.set({ inferring: this.inFlight.size > 0 });
  }

  // -- worker --------------------------------------------------------------

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const factory =
      this.deps.workerFactory ??
      (() =>
        new Worker(new URL('../infra/workers/wllama.worker.ts', import.meta.url), {
          type: 'module',
        }));
    const worker = factory();
    worker.onmessage = (event: MessageEvent<BrainWorkerToMain>) => this.handleWorkerMessage(event.data);
    worker.onerror = (event: ErrorEvent) => {
      this.set({ status: 'error', error: { code: 'WASM_TRAP', message: event.message } });
    };
    this.worker = worker;
    return worker;
  }

  private post(message: MainToBrainWorker): void {
    this.ensureWorker().postMessage(message);
  }

  private handleWorkerMessage(message: BrainWorkerToMain): void {
    switch (message.type) {
      case 'progress':
        this.applyProgress(message.event);
        return;
      case 'loaded':
        if (message.ok) {
          this.set({ status: 'online', notice: null, error: null });
        } else {
          this.set({
            status: 'error',
            error: { code: 'WASM_TRAP', message: message.error ?? 'Brain failed to load.' },
          });
        }
        return;
      case 'sentinel':
        if (message.state === 'loading') this.set({ status: 'warming' });
        else if (message.state === 'ready') this.set({ status: 'online' });
        else this.set({ status: 'safe-guard', previousCrash: true });
        return;
      case 'token': {
        const pending = this.pending.get(message.id);
        if (pending) {
          pending.onToken?.(message.text);
          // Per-request buffer: a late token from turn N never merges into
          // turn N+1's stream text.
          pending.text += message.text;
          this.set({ streamingText: pending.text });
        }
        return;
      }
      case 'done': {
        const pending = this.pending.get(message.id);
        if (pending) {
          this.pending.delete(message.id);
          pending.removeAbort?.();
          pending.resolve(message.text);
        }
        return;
      }
      case 'error': {
        if (typeof message.id === 'number') {
          const pending = this.pending.get(message.id);
          if (pending) {
            this.pending.delete(message.id);
            pending.removeAbort?.();
            pending.reject(new InfraError(message.code as never, message.message));
          }
          return;
        }
        const resumable = message.code === 'PAUSED' || message.code === 'ABORTED';
        if (message.code === 'WASM_TRAP' || message.code === 'GPU_WATCHDOG') {
          // domain-infra-wasm-r2 §3.1: a GPU/WASM stall blacklists WebGPU for the next boot.
          try {
            (this.deps.localStorage ?? safeLocalStorage())?.setItem('pokebreeder_gpu_blacklisted', '1');
          } catch {
            /* storage may be blocked */
          }
        }
        this.set({
          status: resumable ? 'resumable' : 'error',
          error: { code: message.code, message: message.message },
        });
        return;
      }
      case 'cleared':
        this.set({ status: 'ejected', progress: null, profile: null, notice: null });
        return;
      case 'closed':
        this.worker = null;
        return;
    }
  }

  private applyProgress(event: ProgressEvent): void {
    if (event.stage !== 'model_streaming') return;
    const loaded = event.bytesLoaded ?? 0;
    const total = event.bytesTotal ?? 0;
    const now = Date.now();
    let bytesPerSecond: number | null = null;
    if (this.lastProgressSample) {
      const elapsed = Math.max((now - this.lastProgressSample.at) / 1000, 0.001);
      bytesPerSecond = Math.max(0, loaded - this.lastProgressSample.loaded) / elapsed;
    }
    this.lastProgressSample = { at: now, loaded };
    this.set({
      status: 'downloading',
      notice: null,
      progress: {
        bytesLoaded: loaded,
        bytesTotal: total,
        bytesPerSecond,
        etaSeconds:
          bytesPerSecond && bytesPerSecond > 0 && total > 0
            ? Math.ceil((total - loaded) / bytesPerSecond)
            : null,
        phase: event.message ?? null,
      },
    });
  }

  // -- lifecycle actions ---------------------------------------------------

  private resolvedR2BaseUrl(): string | undefined {
    return resolveR2BaseUrl(this.deps.r2BaseUrl);
  }

  async activate(options: { bootAnyway?: boolean } = {}): Promise<void> {
    if (this.state.status === 'downloading' || this.state.status === 'warming') return;
    this.set({ status: 'preflight', error: null });

    // Deterministic SAFE_GUARD scenario for the local lab: never auto-download.
    if (!options.bootAnyway && readSafeguardFlag()) {
      this.set({ status: 'safe-guard', profile: null, previousCrash: false });
      return;
    }

    const caps = this.deps.capabilities ?? (await probePlatformCapabilities());
    const sessionStorage = this.deps.sessionStorage ?? safeSessionStorage();
    const localStorage = this.deps.localStorage ?? safeLocalStorage();
    const r2BaseUrl = this.resolvedR2BaseUrl();

    let manifest = this.deps.manifest;
    if (!manifest) {
      if (!r2BaseUrl) {
        this.set({ status: 'error', error: { code: 'R2_UNREACHABLE', message: 'No model origin configured.' } });
        return;
      }
      try {
        manifest = await (this.deps.loadManifest ?? loadManifest)(r2BaseUrl);
      } catch (err) {
        const infra = toInfraError(err, 'R2_UNREACHABLE');
        this.set({
          status: 'error',
          error: { code: infra.code, message: infra.message },
        });
        return;
      }
    }

    // R2-DELTA-1: the variant comes from the resolved device tier, not from a
    // hardcoded quant. Only the confirmed SAFE_GUARD opt-in selects Q3_K_M.
    const confirmedOptIn = options.bootAnyway === true;
    const variant = resolveTierVariant(manifest, this.state.tier, {
      optIn: confirmedOptIn && resolveDeviceTier(caps) === 'SAFE_GUARD',
    });
    const sentinel = resolveCrashSentinel(sessionStorage);

    let profile: BrainExecutionProfile;
    try {
      profile = await (this.deps.preflight ?? preflightBrain)({
        caps,
        modelMeta: variant,
        r2BaseUrl,
        sessionStorage,
        localStorage,
        ...(this.deps.estimate ? { estimate: this.deps.estimate } : {}),
        ...(this.deps.readCacheState ? { readCacheState: this.deps.readCacheState } : {}),
        ...(this.deps.root ? { root: this.deps.root } : {}),
      });
    } catch (err) {
      this.set({
        status: 'error',
        error: { code: 'WASM_TRAP', message: err instanceof Error ? err.message : String(err) },
      });
      return;
    }

    const needsGuard = profile.tier === 'SAFE_GUARD' || sentinel.previousCrash || profile.requiresUserOptIn;
    if (needsGuard && !options.bootAnyway) {
      this.set({ status: 'safe-guard', profile, previousCrash: sentinel.previousCrash });
      return;
    }

    // domain-infra-wasm-r2 §3.2(1)/§3.1 + TECH-LEAD #15: the hard resource
    // gates are NOT bypassable — `bootAnyway` only skips the SAFE_GUARD /
    // crash-sentinel prompts, never quota or canRunLocally.
    if (!profile.hasEnoughQuota) {
      this.set({
        status: 'error',
        profile,
        error: {
          code: 'OOM_GUARD',
          message: 'INSUFFICIENT LOCAL STORAGE - CLEAR BRAIN CACHE OR USE EYES',
        },
      });
      return;
    }
    if (!profile.canRunLocally) {
      this.set({
        status: 'error',
        profile,
        error: {
          code: 'R2_UNREACHABLE',
          message: 'MODEL SOURCE UNREACHABLE AND NOTHING CACHED - USE EYES',
        },
      });
      return;
    }

    this.set({ profile, previousCrash: sentinel.previousCrash, status: 'downloading', progress: null });
    this.lastProgressSample = null;
    this.post({
      type: 'download',
      params: {
        modelUrl: variant.url,
        filename: variant.filename,
        sizeBytes: variant.sizeBytes,
        sha256: variant.sha256,
        config: {
          n_ctx: profile.wllamaConfig.n_ctx,
          n_batch: profile.wllamaConfig.n_batch,
          n_threads: profile.wllamaConfig.n_threads,
          kvCacheType: profile.wllamaConfig.kvCacheType,
        },
      },
    });
  }

  stayGuided(): void {
    this.set({ status: 'ejected', notice: 'Stayed in Guided Eyes mode.' });
  }

  bootAnyway(): Promise<void> {
    return this.activate({ bootAnyway: true });
  }

  /**
   * Commit point of the BRAIN manual's [ INSERT AND BOOT ] (selection is local
   * to the UI until here). A cold selection (nothing loaded) just adopts the
   * tier and activates it with no purge; a different model that is already
   * loaded takes the single-slot replacement path (`switchTier`).
   */
  async activateTier(tier: BrainTier): Promise<void> {
    const { status } = this.state;
    if (tier === this.state.tier) {
      if (status === 'online' || status === 'downloading' || status === 'warming' || status === 'preflight') return;
      if (status === 'resumable') return this.resume();
      return this.activate();
    }
    if (status === 'online' || status === 'resumable') return this.switchTier(tier);
    this.set({ tier, error: null, notice: null });
    await this.activate();
  }

  async switchTier(tier: BrainTier): Promise<void> {
    if (tier === this.state.tier) return;
    this.hardAbort();
    this.set({
      tier,
      status: 'preflight',
      progress: null,
      streamingText: '',
      error: null,
      // domain-ui-design-system §3.3: model switch never doubles OPFS quota.
      notice: 'Purging stale OPFS model hash...',
    });
    await this.activate();
  }

  /** Cooperative stop: keeps the `.part` file so [ RESUME ] can continue. */
  pauseDownload(): void {
    if (this.state.status !== 'downloading') return;
    this.post({ type: 'pause' });
    this.set({ status: 'resumable', notice: 'Download paused. Resume continues from the saved offset.' });
  }

  /** Hard stop for inference (STOP button / Escape). */
  hardAbort(): void {
    for (const [id, pending] of this.pending) {
      pending.removeAbort?.();
      this.post({ type: 'abort', id });
      pending.reject(new DOMException('Aborted', 'AbortError'));
    }
    this.pending.clear();
    this.inFlight.clear();
    this.syncInferring();
  }

  async resume(): Promise<void> {
    if (this.state.status !== 'resumable') return;
    this.set({ notice: 'Resuming from the saved OPFS offset...' });
    await this.activate();
  }

  async clearCache(): Promise<void> {
    this.hardAbort();
    if (this.worker) this.post({ type: 'clearCache' });
    this.set({ status: 'ejected', progress: null, profile: null, error: null, notice: null });
  }

  // -- BrainLlmPort --------------------------------------------------------

  /** Adapter passed into WorkerBreederEngine.askNaturalLanguage. */
  createLlmPort(): BrainLlmPort {
    return { generate: (request) => this.generate(request) };
  }

  private generate(request: BrainGenerationRequest): Promise<string> {
    const id = ++this.nextInferenceId;
    return new Promise<string>((resolve, reject) => {
      if (request.signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      // R2-DELTA-14: every in-flight turn is tracked by id, so one turn's
      // completion can never clear another's `inferring` state and its stream
      // text can never interleave into another turn's buffer.
      this.inFlight.add(id);
      this.syncInferring();
      this.set({ streamingText: '' });

      const pending: PendingInference = { resolve, reject, onToken: request.onToken, text: '' };
      const onAbort = (): void => {
        this.pending.delete(id);
        this.post({ type: 'abort', id });
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (request.signal) {
        request.signal.addEventListener('abort', onAbort, { once: true });
        pending.removeAbort = () => request.signal?.removeEventListener('abort', onAbort);
      }
      this.pending.set(id, pending);
      this.post({
        type: 'infer',
        id,
        system: request.system,
        prompt: request.prompt,
        grammar: request.grammar,
        max_tokens: request.maxTokens,
        temperature: request.temperature,
        repeat_penalty: request.repeatPenalty,
        stream: request.onToken !== undefined,
      });
    }).finally(() => {
      this.inFlight.delete(id);
      this.syncInferring();
    });
  }
}

/** App-wide Brain lifecycle store. Nothing is downloaded until `activate()`. */
export const brainStore = new BrainStore();

export function useBrainStore(store: BrainStore = brainStore): BrainState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
