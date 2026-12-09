import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  if (typeof document !== 'undefined') cleanup();
  if (typeof localStorage !== 'undefined') localStorage.clear();
  if (typeof sessionStorage !== 'undefined') sessionStorage.clear();
});

class ResizeObserverMock implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

if (!('ResizeObserver' in globalThis)) {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    value: ResizeObserverMock,
    writable: true,
  });
}

if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
}

if (typeof window !== 'undefined' && !('DOMMatrixReadOnly' in window)) {
  class DOMMatrixReadOnlyMock {
    m22 = 1;
    constructor(_transform?: string) {}
    translate(): DOMMatrixReadOnlyMock {
      return this;
    }
    scale(): DOMMatrixReadOnlyMock {
      return this;
    }
    multiply(): DOMMatrixReadOnlyMock {
      return this;
    }
    inverse(): DOMMatrixReadOnlyMock {
      return this;
    }
    transformPoint(point: { x: number; y: number }) {
      return { ...point, z: 0, w: 1 };
    }
  }
  Object.defineProperty(window, 'DOMMatrixReadOnly', {
    writable: true,
    value: DOMMatrixReadOnlyMock,
  });
}

if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
