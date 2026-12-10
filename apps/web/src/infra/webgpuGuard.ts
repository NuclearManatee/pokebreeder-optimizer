/**
 * WebGPU guard (domain-infra-wasm-r2 §3.1): rejects software/fallback adapters
 * and provides a 12-15 s watchdog that blacklists the GPU and recovers on WASM.
 */

export type WebGpuStatus = 'hardware' | 'software-rejected' | 'unavailable' | 'blacklisted';

/** domain-infra-wasm-r2 §3.1 stall window: 12–15 s (upper bound used). */
export const WEBGPU_WATCHDOG_MS = 15_000;
export const WEBGPU_WATCHDOG_MIN_MS = 12_000;

export const GPU_BLACKLIST_KEY = 'pokebreeder_gpu_blacklisted';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined;

export interface WebGpuAdapterInfo {
  isFallbackAdapter?: boolean;
  name?: string;
  vendor?: string;
  description?: string;
}

export function isSoftwareAdapter(adapter: WebGpuAdapterInfo | null | undefined): boolean {
  if (!adapter) return false;
  if (adapter.isFallbackAdapter === true) return true;
  const text = `${adapter.name ?? ''} ${adapter.vendor ?? ''} ${adapter.description ?? ''}`.toLowerCase();
  return (
    text.includes('swiftshader') ||
    text.includes('basic render driver') ||
    text.includes('llvmpipe') ||
    text.includes('software')
  );
}

export function isGpuBlacklisted(storage?: StorageLike): boolean {
  const s = storage ?? null;
  return s?.getItem?.(GPU_BLACKLIST_KEY) === '1';
}

export function blacklistGpu(storage?: StorageLike): void {
  (storage ?? null)?.setItem?.(GPU_BLACKLIST_KEY, '1');
}

export function clearGpuBlacklist(storage?: StorageLike): void {
  (storage ?? null)?.removeItem?.(GPU_BLACKLIST_KEY);
}

export interface WebGpuProbeDeps {
  gpu?: { requestAdapter(options?: { powerPreference?: string }): Promise<any> } | null | undefined;
  localStorage?: StorageLike;
}

export async function probeWebGpu(deps: WebGpuProbeDeps = {}): Promise<{ status: WebGpuStatus; adapterName?: string }> {
  const storage = deps.localStorage;
  if (isGpuBlacklisted(storage)) return { status: 'blacklisted' };

  const gpu =
    deps.gpu !== undefined
      ? deps.gpu
      : typeof navigator !== 'undefined'
        ? (navigator as unknown as { gpu?: WebGpuProbeDeps['gpu'] }).gpu
        : undefined;

  if (!gpu) return { status: 'unavailable' };

  let adapter: any = null;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch {
    adapter = null;
  }
  if (!adapter) return { status: 'unavailable' };

  let info: WebGpuAdapterInfo = {};
  try {
    if (typeof adapter.requestAdapterInfo === 'function') {
      const raw = await adapter.requestAdapterInfo();
      info = {
        isFallbackAdapter: raw?.isFallbackAdapter ?? adapter.isFallbackAdapter,
        name: raw?.description ?? raw?.name ?? adapter.name,
        vendor: raw?.vendor ?? adapter.vendor,
        description: raw?.description,
      };
    } else {
      info = {
        isFallbackAdapter: adapter.isFallbackAdapter,
        name: adapter.name,
        vendor: adapter.vendor,
        description: adapter.description,
      };
    }
  } catch {
    info = { isFallbackAdapter: adapter.isFallbackAdapter, name: adapter.name, vendor: adapter.vendor };
  }

  if (isSoftwareAdapter(info)) return { status: 'software-rejected', adapterName: info.name };

  return { status: 'hardware', adapterName: info.name };
}

export interface WebGpuWatchdog {
  start(): void;
  cancel(): void;
  readonly fired: boolean;
}

export interface WebGpuWatchdogOptions {
  timeoutMs?: number;
  onTimeout: () => void;
  setTimeoutFn?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
}

export function createWebGpuWatchdog(options: WebGpuWatchdogOptions): WebGpuWatchdog {
  const setTimeoutFn = options.setTimeoutFn ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimeoutFn = options.clearTimeoutFn ?? ((id) => clearTimeout(id));
  let timer: ReturnType<typeof setTimeout> | null = null;
  let fired = false;
  return {
    get fired() {
      return fired;
    },
    start() {
      if (timer !== null) return;
      timer = setTimeoutFn(() => {
        fired = true;
        timer = null;
        options.onTimeout();
      }, options.timeoutMs ?? 12_000);
    },
    cancel() {
      if (timer !== null) {
        clearTimeoutFn(timer);
        timer = null;
      }
    },
  };
}