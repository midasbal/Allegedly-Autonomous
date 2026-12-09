'use client';

import { useSyncExternalStore } from 'react';

/**
 * Tracks a media query. The server and the first client render use `fallback`, so hydration matches; the real value
 * follows at once after hydration.
 */
export function useMediaQuery(query: string, fallback = false): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', notify);
      return () => list.removeEventListener('change', notify);
    },
    () => window.matchMedia(query).matches,
    () => fallback,
  );
}

export const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
