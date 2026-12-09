import { useCallback, useEffect, useState } from 'react';
import { REDUCED_MOTION_STORAGE_KEY } from '../state/session-contract';
import { REDUCED_MOTION_QUERY } from './use-media-query';

function readInitialPreference(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const stored = window.localStorage.getItem(REDUCED_MOTION_STORAGE_KEY);
    if (stored === '1' || stored === 'true') return true;
    if (stored === '0' || stored === 'false') return false;
  } catch {
    // Storage can be unavailable (private mode); fall through to the OS preference.
  }
  return typeof window.matchMedia === 'function' ? window.matchMedia(REDUCED_MOTION_QUERY).matches : false;
}

/**
 * Mirrors the OS preference into `data-reduced-motion` on <html> and lets the header
 * toggle override it for this browser (domain-ui-design-system §3.4).
 */
export function useReducedMotion(): { reducedMotion: boolean; toggleReducedMotion: () => void } {
  const [reducedMotion, setReducedMotion] = useState<boolean>(readInitialPreference);

  useEffect(() => {
    document.documentElement.dataset.reducedMotion = reducedMotion ? 'true' : 'false';
  }, [reducedMotion]);

  const toggleReducedMotion = useCallback(() => {
    setReducedMotion((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Non-fatal: the toggle still applies for this session.
      }
      return next;
    });
  }, []);

  return { reducedMotion, toggleReducedMotion };
}
