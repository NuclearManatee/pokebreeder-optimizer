/**
 * B03-M3 · Locale-independent comparator.
 *
 * `String.prototype.localeCompare` depends on the host ICU locale, which makes
 * generated dataset row order and train/val/test assignment non-reproducible
 * across machines. Code-unit comparison is stable everywhere.
 */
export function compareCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
