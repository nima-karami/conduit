import type { PersistedDoc } from '@conduit/workspace/protocol';
import { useCallback, useEffect, useRef } from 'react';

const SAVE_DELAY_MS = 400;

/**
 * Saves the open tabs a moment after they last changed. The returned function saves a waiting
 * change at once: a quit would otherwise lose the tab picked just before it.
 */
export function useSavedTabs(
  docs: PersistedDoc[],
  save: (docs: PersistedDoc[]) => void,
  /** Tabs from the last run are still to come, so `docs` is not the whole list yet. */
  restoring: () => boolean,
): () => void {
  const now = useRef({ save, restoring });
  now.current = { save, restoring };
  const waiting = useRef<PersistedDoc[] | null>(null);
  const flush = useCallback(() => {
    const changed = waiting.current;
    if (!changed) return;
    waiting.current = null;
    if (!now.current.restoring()) now.current.save(changed);
  }, []);
  useEffect(() => {
    waiting.current = docs;
    const timer = setTimeout(flush, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [docs, flush]);
  return flush;
}
