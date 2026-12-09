// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { DEFAULT_ROUTE, buildSearch, parseRoute, readLocationRoute } from './router';

describe('parseRoute', () => {
  it('reads the two QA flags only when their value is exactly 1', () => {
    expect(parseRoute('?diag=1')).toEqual({ diag: true, safeGuard: false });
    expect(parseRoute('?safeguard=1')).toEqual({ diag: false, safeGuard: true });
    expect(parseRoute('?diag=1&safeguard=1')).toEqual({ diag: true, safeGuard: true });
    expect(parseRoute('?safeguard=1&diag=1')).toEqual({ diag: true, safeGuard: true });
  });

  it('treats empty, junk and near-miss values as false', () => {
    for (const search of ['', '?', '?diag', '?diag=', '?diag=0', '?diag=true', '?diag=yes', '?DIAG=1', '?other=1']) {
      expect(parseRoute(search)).toEqual(DEFAULT_ROUTE);
    }
    expect(parseRoute('?diag=1&safeguard=0')).toEqual({ diag: true, safeGuard: false });
    expect(parseRoute('?diag=0&safeguard=1')).toEqual({ diag: false, safeGuard: true });
  });

  it('accepts searches with or without a leading question mark', () => {
    expect(parseRoute('diag=1&safeguard=1')).toEqual(parseRoute('?diag=1&safeguard=1'));
  });
});

describe('buildSearch', () => {
  it('round-trips every flag combination and omits absent flags', () => {
    const routes = [
      DEFAULT_ROUTE,
      { diag: true, safeGuard: false },
      { diag: false, safeGuard: true },
      { diag: true, safeGuard: true },
    ] as const;

    for (const route of routes) {
      expect(parseRoute(buildSearch(route))).toEqual(route);
    }
    expect(buildSearch(DEFAULT_ROUTE)).toBe('');
    expect(buildSearch({ diag: true, safeGuard: false })).toBe('?diag=1');
    expect(buildSearch({ diag: false, safeGuard: true })).toBe('?safeguard=1');
    expect(buildSearch({ diag: true, safeGuard: true })).toBe('?diag=1&safeguard=1');
  });
});

describe('readLocationRoute', () => {
  it('mirrors the current window search', () => {
    const original = window.location.search;
    window.history.replaceState(null, '', '/?diag=1&safeguard=1');
    try {
      expect(readLocationRoute()).toEqual({ diag: true, safeGuard: true });
    } finally {
      window.history.replaceState(null, '', original || '/');
    }
  });
});
