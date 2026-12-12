import { useCallback, useEffect, useRef, useState } from 'react';
import type { LibraryConfig, LibraryUiState, SourceCheck } from '../src/contracts/library';
import { libraryBridge, subscribe } from './bridge';
import { LIBRARY_STR as S } from './library-strings';

type Edit = (config: LibraryConfig) => LibraryConfig | null;
type CheckResult = Extract<SourceCheck, { verdict: 'ok' | 'warning' }>;

export function libraryError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useLibraryState(api = libraryBridge) {
  const latest = useRef<LibraryUiState | null>(null);
  const pending = useRef(false);
  const lastEdit = useRef<Edit | null>(null);
  const [state, setState] = useState<LibraryUiState | null>(null);
  const [draft, setDraft] = useState<LibraryConfig | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [retryable, setRetryable] = useState(false);
  const reloadRef = useRef<() => void>(() => {});

  const accept = useCallback((next: LibraryUiState) => {
    if (latest.current && latest.current.config.rev > next.config.rev) return;
    latest.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    if (!api) return;
    let active = true;
    const unsubscribe = subscribe((msg) => {
      if (msg.type === 'library:state') accept(msg.state);
    });
    const reload = () => {
      setError('');
      void api.get().then(
        (next) => {
          if (active) accept(next);
        },
        (cause: unknown) => {
          if (active) setError(libraryError(cause));
        },
      );
    };
    reloadRef.current = reload;
    reload();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [accept, api]);

  async function save(edit: Edit): Promise<boolean> {
    if (!api || !latest.current || pending.current) return false;
    const next = edit(latest.current.config);
    if (!next) return false;
    pending.current = true;
    setDraft(next);
    setError('');
    setNotice('');
    setRetryable(false);
    lastEdit.current = null;
    try {
      const result = await api.save(next);
      if (!result.ok && result.reason === 'stale_rev') {
        try {
          accept(await api.get());
          setNotice(S.conflict);
        } catch (cause) {
          setError(`${S.conflictFailed} ${libraryError(cause)}`);
        }
        return false;
      }
      if (!result.ok) throw new Error(result.message);
      // Save broadcasts the authoritative state; get also covers a missed event.
      if (latest.current.config.rev < result.rev) {
        try {
          accept(await api.get());
        } catch (cause) {
          accept({ ...latest.current, config: { ...next, rev: result.rev } });
          setError(`${S.failed} ${libraryError(cause)}`);
        }
      }
      return true;
    } catch (cause) {
      lastEdit.current = edit;
      setRetryable(true);
      setError(libraryError(cause));
      return false;
    } finally {
      pending.current = false;
      setDraft(null);
    }
  }

  async function checkSource(path: string): Promise<CheckResult | null> {
    if (!api) return null;
    setError('');
    setRetryable(false);
    try {
      const result = await api.checkSource(path);
      if (result.verdict !== 'refused') return result;
      setError(result.message);
    } catch (cause) {
      setError(libraryError(cause));
    }
    return null;
  }

  return {
    state,
    config: draft ?? state?.config,
    saving: !!draft,
    available: !!api,
    error,
    setError,
    notice,
    retry:
      retryable && lastEdit.current
        ? () => {
            if (lastEdit.current) void save(lastEdit.current);
          }
        : undefined,
    reload: () => reloadRef.current(),
    save,
    checkSource,
  };
}
