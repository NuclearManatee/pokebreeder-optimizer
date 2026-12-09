/**
 * Dependency-free URL routing. The app has no page router: it switches deck tabs in
 * memory and reads two query flags that QA/deep links rely on.
 */
export interface AppRoute {
  readonly diag: boolean;
  readonly safeGuard: boolean;
}

export const DEFAULT_ROUTE: AppRoute = { diag: false, safeGuard: false };

export function parseRoute(search: string): AppRoute {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  return {
    diag: params.get('diag') === '1',
    safeGuard: params.get('safeguard') === '1',
  };
}

export function buildSearch(route: AppRoute): string {
  const params = new URLSearchParams();
  if (route.diag) params.set('diag', '1');
  if (route.safeGuard) params.set('safeguard', '1');
  const search = params.toString();
  return search ? `?${search}` : '';
}

/** Reads the current location without touching history (safe in jsdom). */
export function readLocationRoute(): AppRoute {
  if (typeof window === 'undefined') return DEFAULT_ROUTE;
  return parseRoute(window.location.search);
}
