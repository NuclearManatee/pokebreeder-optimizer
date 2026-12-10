// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import { App } from '../../app/App';
import { EyesRuntimeStatus } from './EyesRuntimeStatus';
import { WorkerBreederEngine } from '../../engine/workerBreederEngine';
import { SessionProvider } from '../../state/sessionStore';
import type { MainToWorker, WorkerToMain } from '../../infra/workers/relate-protocol';

const manifest = {
  database: {
    seed: {
      url: 'http://r2.test/db/pokedex-seed-000000000000.json.gz',
      filename: 'pokedex-seed-000000000000.json.gz',
      sizeBytes: 100,
      sha256: '0'.repeat(64),
      compression: 'gzip',
      uncompressedSizeBytes: 200,
      domainPerimeter: 'strict-gen9-scarlet-violet',
    },
  },
} as never;

/** Minimal in-memory-mode fake on the real worker protocol. */
class InMemoryFakeWorker {
  onmessage: ((event: MessageEvent<WorkerToMain>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: MainToWorker): void {
    if (message.type === 'boot') {
      setTimeout(() => {
        this.onmessage?.(
          new MessageEvent('message', {
            data: {
              type: 'ready',
              storageMode: 'in-memory',
              seedHash12: '000000000000',
              hydrated: true,
              cacheHit: false,
            },
          })
        );
      }, 0);
    }
  }
  terminate(): void {}
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

function readStatusEl(): HTMLElement {
  const el = document.querySelector('[data-testid="eyes-runtime-status"]');
  if (!el) throw new Error('eyes-runtime-status test id not rendered');
  return el as HTMLElement;
}

describe('EyesRuntimeStatus · runtime identity + degradation surface (R2-B08b-2/-4)', () => {
  it('renders the mock engine identity and ram storage mode in the mock build', () => {
    render(<App />);
    const status = readStatusEl();
    expect(status.getAttribute('data-engine')).toBe('mock');
    expect(status.getAttribute('data-storage-mode')).toBe('ram');
    expect(status.getAttribute('data-state')).toBe('ready');
    // No multi-tab banner while the mock engine is intact.
    expect(status.getAttribute('role')).toBeNull();
    expect(screen.queryByText(/TERMINAL ALREADY ACTIVE IN ANOTHER TAB/i)).toBeNull();
  });

  it('reports an unknown cache hit for the mock engine', () => {
    render(<App />);
    expect(readStatusEl().getAttribute('data-cache-hit')).toBe('unknown');
  });

  it('shows the multi-tab / in-memory banner when the worker engine degrades (hard invariant)', async () => {
    const engine = new WorkerBreederEngine({
      worker: new InMemoryFakeWorker() as unknown as Worker,
      manifest,
      r2BaseUrl: 'http://r2.test',
    });
    await engine.boot();

    render(
      <SessionProvider engine={engine}>
        <EyesRuntimeStatus />
      </SessionProvider>
    );

    const status = readStatusEl();
    expect(status.getAttribute('data-engine')).toBe('worker');
    expect(status.getAttribute('data-storage-mode')).toBe('in-memory');
    await screen.findByRole('alert');
    expect(screen.getByText(/TERMINAL ALREADY ACTIVE IN ANOTHER TAB/i)).not.toBeNull();
    expect(status.getAttribute('data-warnings')).toContain('LOCKS_UNAVAILABLE');
  });
});
