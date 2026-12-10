import type { ProgressBus, ProgressEvent } from '@pokebreeder/core';

/**
 * Unified progress channel for the Eyes worker and the seed streamer.
 * `subscribe` returns an unsubscribe function (core ProgressBus contract).
 */
export class ProgressBusImpl implements ProgressBus {
  private readonly listeners = new Set<(event: ProgressEvent) => void>();

  emit(event: ProgressEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  subscribe(callback: (event: ProgressEvent) => void): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

/** Strictly below the 250 ms anti-stall threshold from domain-infra-wasm-r2 §1. */
export const HEARTBEAT_INTERVAL_MS = 200;

export interface HeartbeatState {
  stage: 'seed_streaming' | 'model_streaming';
  bytesLoaded: number;
  bytesTotal: number;
}

/**
 * Emits a progress event at a fixed interval while a long WASM/hydration task
 * runs. ETA is derived from the byte delta between two ticks.
 */
export class Heartbeat {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastBytes = 0;
  private lastAt = 0;

  constructor(
    private readonly bus: ProgressBus,
    private readonly readState: () => HeartbeatState,
    private readonly intervalMs: number = HEARTBEAT_INTERVAL_MS,
  ) {}

  start(): void {
    if (this.timer !== null) return;
    this.lastBytes = this.readState().bytesLoaded;
    this.lastAt = Date.now();
    this.timer = setInterval(() => this.tick(), this.intervalMs);
  }

  private tick(): void {
    const state = this.readState();
    const now = Date.now();
    const elapsedSeconds = Math.max((now - this.lastAt) / 1000, 0.001);
    const bytesPerSecond = Math.max(0, state.bytesLoaded - this.lastBytes) / elapsedSeconds;
    const remaining = Math.max(0, state.bytesTotal - state.bytesLoaded);
    this.lastBytes = state.bytesLoaded;
    this.lastAt = now;

    this.bus.emit({
      stage: state.stage,
      bytesLoaded: state.bytesLoaded,
      bytesTotal: state.bytesTotal,
      etaSeconds: bytesPerSecond > 0 ? Math.ceil(remaining / bytesPerSecond) : undefined,
      message: state.bytesTotal > 0 ? `${Math.round((state.bytesLoaded / state.bytesTotal) * 100)}%` : undefined,
    });
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  get running(): boolean {
    return this.timer !== null;
  }
}
