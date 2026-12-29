import type {
  LibraryConfig,
  LibrarySource,
  LibraryUiState,
  SourceCheck,
} from '@conduit/workspace/contracts/library';
import { createLatest } from '@conduit/workspace/latest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getLibraryBridge, subscribe } from '../bridge';
import { pushToast } from '../overlays/toast-store';
import { LIBRARY_STR as S } from './library-strings';

type Edit = (config: LibraryConfig) => LibraryConfig | null;
type CheckResult = Extract<SourceCheck, { verdict: 'ok' | 'warning' }>;

export function libraryError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useLibraryState(api = getLibraryBridge()) {
  const latest = useRef<LibraryUiState | null>(null);
  const states = useRef(createLatest());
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

  const refresh = useCallback(
    async (isActive: () => boolean = () => true) => {
      if (!api) return;
      const turn = states.current.ask();
      const next = await api.get();
      if (isActive() && states.current.accept('state', turn)) accept(next);
    },
    [accept, api],
  );

  useEffect(() => {
    if (!api) return;
    let active = true;
    const unsubscribe = subscribe((msg) => {
      if (msg.type !== 'library:state') return;
      states.current.wrote('state');
      accept(msg.state);
    });
    const reload = () => {
      setError('');
      void refresh(() => active).catch((cause: unknown) => {
        if (active) setError(libraryError(cause));
      });
    };
    reloadRef.current = reload;
    reload();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [accept, api, refresh]);

  async function saveEdit(edit: Edit): Promise<'saved' | 'unchanged' | 'failed'> {
    if (!api || !latest.current || pending.current) return 'failed';
    const next = edit(latest.current.config);
    if (!next) return 'unchanged';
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
          await refresh();
          setNotice(S.conflict);
        } catch (cause) {
          setError(`${S.conflictFailed} ${libraryError(cause)}`);
        }
        return 'failed';
      }
      if (!result.ok) throw new Error(result.message);
      // Save broadcasts the authoritative state; get also covers a missed event.
      if (latest.current.config.rev < result.rev) {
        try {
          await refresh();
        } catch (cause) {
          setError(`${S.savedRefreshFailed} ${libraryError(cause)}`);
        }
        if (latest.current.config.rev < result.rev) {
          accept({ ...latest.current, config: { ...next, rev: result.rev } });
        }
      }
      return 'saved';
    } catch (cause) {
      lastEdit.current = edit;
      setRetryable(true);
      setError(libraryError(cause));
      return 'failed';
    } finally {
      pending.current = false;
      setDraft(null);
    }
  }

  async function save(edit: Edit) {
    return (await saveEdit(edit)) === 'saved';
  }

  async function undo(
    edit: (config: LibraryConfig) => LibraryConfig | string,
    onRestored?: () => void,
  ) {
    let reason = S.undoNoChange;
    const outcome = await saveEdit((config) => {
      const next = edit(config);
      if (typeof next !== 'string') return next;
      reason = next;
      return null;
    });
    if (outcome === 'saved') onRestored?.();
    if (outcome === 'unchanged') pushToast({ variant: 'info', message: reason });
    if (outcome === 'failed')
      pushToast({
        variant: 'error',
        message: S.undoRetry,
        action: { label: S.retry, run: () => void undo(edit, onRestored) },
      });
  }

  async function restoreSource(collectionId: string, source: LibrarySource) {
    await undo((config) => {
      const collection = config.collections.find(({ id }) => id === collectionId);
      if (!collection) return S.collectionGone;
      if (collection.sources.some(({ id }) => id === source.id)) return S.sourceRestored;
      return {
        ...config,
        collections: config.collections.map((entry) =>
          entry === collection ? { ...entry, sources: [...entry.sources, source] } : entry,
        ),
      };
    });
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
    undo,
    restoreSource,
    checkSource,
  };
}
