import type { FolderCalls, FolderEntry, FolderError } from '@conduit/protocol/network/folders';
import { useEffect, useEffectEvent, useState } from 'react';

const TYPING_MS = 180;

export interface FolderMatches {
  entries: readonly FolderEntry[];
  truncated: boolean;
}

export function useFolderSearch(
  calls: FolderCalls,
  under: string | null,
  text: string | null,
  hidden: boolean,
  onFailure: (error: FolderError) => void,
): { matches: FolderMatches | null; searching: boolean } {
  const [matches, setMatches] = useState<FolderMatches | null>(null);
  const [searching, setSearching] = useState(false);
  const failed = useEffectEvent(onFailure);
  const wanted = text?.trim() ?? '';

  useEffect(() => {
    if (under === null || wanted === '') {
      setMatches(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const id = crypto.randomUUID();
    let state: 'waiting' | 'asked' | 'done' = 'waiting';
    let current = true;
    const timer = setTimeout(async () => {
      state = 'asked';
      const reply = await calls.search({ id, under, text: wanted, hidden });
      state = 'done';
      if (!current) return;
      setSearching(false);
      if (reply.ok) setMatches({ entries: reply.value.matches, truncated: reply.value.truncated });
      else failed(reply.error);
    }, TYPING_MS);
    return () => {
      current = false;
      clearTimeout(timer);
      if (state === 'asked') void calls.cancelSearch({ id });
    };
  }, [calls, under, wanted, hidden]);

  return { matches, searching };
}
