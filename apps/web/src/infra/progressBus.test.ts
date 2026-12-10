import type { ProgressEvent } from '@pokebreeder/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HEARTBEAT_INTERVAL_MS, Heartbeat, ProgressBusImpl } from './progressBus';

describe('ProgressBusImpl', () => {
  it('delivers events to every subscriber and unsubscribes cleanly', () => {
    const bus = new ProgressBusImpl();
    const a: ProgressEvent[] = [];
    const b: ProgressEvent[] = [];
    const offA = bus.subscribe((event) => a.push(event));
    bus.subscribe((event) => b.push(event));

    bus.emit({ stage: 'ready' });
    offA();
    bus.emit({ stage: 'error', message: 'boom' });

    expect(a).toEqual([{ stage: 'ready' }]);
    expect(b).toHaveLength(2);
    expect(bus.listenerCount).toBe(1);
  });

  it('keeps the anti-stall interval strictly below 250 ms', () => {
    expect(HEARTBEAT_INTERVAL_MS).toBeLessThan(250);
  });
});

describe('Heartbeat', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits periodic progress with bytes and ETA', () => {
    const bus = new ProgressBusImpl();
    const events: ProgressEvent[] = [];
    bus.subscribe((event) => events.push(event));

    let loaded = 0;
    const heartbeat = new Heartbeat(bus, () => ({ stage: 'seed_streaming', bytesLoaded: loaded, bytesTotal: 1_000 }));
    heartbeat.start();
    loaded = 500;
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    loaded = 1_000;
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    heartbeat.stop();

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ stage: 'seed_streaming', bytesLoaded: 500, bytesTotal: 1_000 });
    expect(events[1]).toMatchObject({ bytesLoaded: 1_000 });
    expect(events[0]).toHaveProperty('etaSeconds');
    expect(heartbeat.running).toBe(false);
  });

  it('does not emit after stop', () => {
    const bus = new ProgressBusImpl();
    const spy = vi.fn();
    bus.subscribe(spy);
    const heartbeat = new Heartbeat(bus, () => ({ stage: 'seed_streaming', bytesLoaded: 1, bytesTotal: 2 }));
    heartbeat.start();
    heartbeat.stop();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 3);
    expect(spy).not.toHaveBeenCalled();
  });

  it('emits a phase-only warming_up event for boot phases without byte counts (R2-B07a1-6)', () => {
    const bus = new ProgressBusImpl();
    const events: ProgressEvent[] = [];
    bus.subscribe((event) => events.push(event));
    const heartbeat = new Heartbeat(bus, () => ({ stage: 'warming_up', bytesLoaded: 0, bytesTotal: 0, message: 'wasm init' }));
    heartbeat.start();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(events).toEqual([{ stage: 'warming_up', message: 'wasm init' }]);
  });

  it('honours an explicit message override on byte stages', () => {
    const bus = new ProgressBusImpl();
    const events: ProgressEvent[] = [];
    bus.subscribe((event) => events.push(event));
    const heartbeat = new Heartbeat(bus, () => ({
      stage: 'seed_streaming',
      bytesLoaded: 10,
      bytesTotal: 100,
      message: 'hydrating',
    }));
    heartbeat.start();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(events[0]).toMatchObject({ stage: 'seed_streaming', bytesLoaded: 10, bytesTotal: 100, message: 'hydrating' });
  });

  it('pause/resume suspend and restore emission without ending the heartbeat', () => {
    const bus = new ProgressBusImpl();
    const spy = vi.fn();
    bus.subscribe(spy);
    const heartbeat = new Heartbeat(bus, () => ({ stage: 'seed_streaming', bytesLoaded: 1, bytesTotal: 2 }));
    heartbeat.start();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(spy).toHaveBeenCalledTimes(1);

    heartbeat.pause();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 3);
    expect(spy).toHaveBeenCalledTimes(1);

    heartbeat.resume();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(heartbeat.running).toBe(true);
  });
});
