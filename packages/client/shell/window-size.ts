import { useSyncExternalStore } from 'react';

export type WindowSize = 'full' | 'narrow' | 'phone';

/** Network core §8 "Narrow window". */
const FULL = '(min-width: 1024px)';
const PHONE = '(max-width: 599px)';

export function currentWindowSize(): WindowSize {
  if (typeof matchMedia !== 'function' || matchMedia(FULL).matches) return 'full';
  return matchMedia(PHONE).matches ? 'phone' : 'narrow';
}
function subscribe(listener: () => void): () => void {
  const queries = typeof matchMedia === 'function' ? [matchMedia(FULL), matchMedia(PHONE)] : [];
  for (const query of queries) query.addEventListener('change', listener);
  return () => {
    for (const query of queries) query.removeEventListener('change', listener);
  };
}

export function useWindowSize(): WindowSize {
  return useSyncExternalStore(subscribe, currentWindowSize);
}
