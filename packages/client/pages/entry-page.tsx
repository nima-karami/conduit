import type { NetworkErrorCode, NetworkResult } from '@conduit/protocol/network/result';
import { type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import type { PasskeyError } from '../shell/passkey';
import { ThemeGround } from '../themes/theme-ground';
import { ENTRY_STR } from './entry-strings';
import './entry-page.css';

/** One question on a page of its own: sign in, connect a machine, answer an invite. */
export function EntryPage({
  title,
  about,
  tab = title,
  error,
  children,
}: {
  title: string;
  /** More on the title, for its tooltip and screen readers. */
  about?: string;
  /** The browser tab's name. */
  tab?: string;
  error?: string | null;
  children?: ReactNode;
}) {
  const heading = useId();
  useEffect(() => {
    document.title = tab;
  }, [tab]);
  return (
    <main className="entry" aria-labelledby={heading}>
      <ThemeGround />
      <div className="entry__card">
        <header className="entry__head">
          <img src="/logo.png" alt="" className="entry__logo" />
          <h1 id={heading} title={about}>
            {title}
          </h1>
        </header>
        {/* Always there, so a screen reader announces what appears in it. */}
        <p className="entry__error" role="alert">
          {error}
        </p>
        {children}
      </div>
    </main>
  );
}

type Loaded<T> = { value: T | null; error: NetworkErrorCode | null; retry(): void };
/** `load` has to be stable; a new one loads again. */
export function useLoaded<T>(load: (signal: AbortSignal) => Promise<NetworkResult<T>>): Loaded<T> {
  const [result, setResult] = useState<NetworkResult<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another attempt loads the same thing again
  useEffect(() => {
    const abort = new AbortController();
    setResult(null);
    void load(abort.signal).then((next) => {
      if (!abort.signal.aborted) setResult(next);
    });
    return () => abort.abort();
  }, [load, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return {
    value: result?.ok ? result.value : null,
    error: result && !result.ok ? result.error : null,
    retry,
  };
}

/** What to say after an action failed. A person who stopped their passkey prompt knows that already. */
export function problem(
  error: PasskeyError,
  own: Partial<Record<PasskeyError, string>> = {},
): string | null {
  if (error === 'cancelled') return null;
  if (own[error]) return own[error];
  return error === 'cloud_unreachable' || error === 'timeout'
    ? ENTRY_STR.unreachable
    : ENTRY_STR.failed;
}

/** The page while its question is loading, or when it couldn't be. */
export function EntryWaiting({
  error,
  retry,
  own,
}: {
  error: NetworkErrorCode | null;
  retry(): void;
  own: Partial<Record<PasskeyError, string>>;
}) {
  if (!error)
    return (
      <main className="entry" aria-busy="true" aria-label={ENTRY_STR.loading}>
        <ThemeGround />
        <div className="entry__card entry__card--empty" />
      </main>
    );
  return (
    <EntryPage title={problem(error, own) ?? ENTRY_STR.failed} tab="Conduit">
      {/* A code that is over stays over. A limit passes. */}
      {!(own[error] && error === 'expired') && (
        <div className="entry__actions">
          <button type="button" className="btn btn--page" onClick={retry}>
            {ENTRY_STR.retry}
          </button>
        </div>
      )}
    </EntryPage>
  );
}
