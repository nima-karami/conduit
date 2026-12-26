import type { ReactNode } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { openExternal } from '../../bridge';
import { assert, enroll, type PasskeyResult, signInAgain } from '../../shell/passkey';
import { useDirectory, useNavigation } from '../../shell/seams';
import { parseTarget, returnKey, reviewUrl } from './browser-review';
import { Dialog } from './common';
import {
  type BrowserReview,
  LibraryBridge,
  type LibraryCopyCalls,
  type LibraryMachine,
} from './machine';
import { inWords } from './refusal';

function unwrap<T>(response: PasskeyResult<T>) {
  if (response.ok) return response.value;
  if (response.error === 'cancelled') throw new DOMException('Cancelled', 'AbortError');
  throw Error(inWords(response.error));
}
export function LibraryProvider({
  calls,
  copy,
  children,
  cloudOrigin,
}: {
  calls?: LibraryMachine;
  copy?: LibraryCopyCalls;
  children: ReactNode;
  cloudOrigin?: string;
}) {
  const nav = useNavigation(),
    dir = useDirectory();
  const [target] = useState(() =>
    location.protocol === 'file:'
      ? undefined
      : parseTarget(location.hash) || parseTarget(sessionStorage.getItem(returnKey) ?? ''),
  );
  const routed = useRef(false);
  useEffect(() => {
    if (!target || routed.current) return;
    if (location.hash.startsWith('#library=')) {
      sessionStorage.setItem(returnKey, location.hash);
      history.replaceState(history.state, '', location.pathname + location.search);
    }
    if (!dir?.networks.some((n) => n.id === target.network)) return;
    routed.current = true;
    sessionStorage.removeItem(returnKey);
    nav.go({
      view: 'dashboard',
      section: 'library',
      page: target.action === 'approve' ? 'changes' : 'history',
    });
  }, [target, nav, dir]);
  const [again, ask] = useState<BrowserReview>();
  const [error, fail] = useState('');
  const value = useMemo(
    () => ({
      machine: calls,
      copy,
      target,
      openBrowser:
        location.protocol === 'file:'
          ? (review: BrowserReview) => {
              if (!cloudOrigin || !openExternal(reviewUrl(cloudOrigin, review)))
                throw Error('Open Library in your browser.');
            }
          : undefined,
      async sign(options: Record<string, unknown>) {
        return unwrap(await assert(options));
      },
      async enroll(review: BrowserReview) {
        const result = await enroll();
        if (!result.ok && result.error === 'sign_in_again') {
          ask(review);
          throw new DOMException('Sign in again', 'AbortError');
        }
        unwrap(result);
      },
    }),
    [calls, copy, cloudOrigin, target],
  );
  return (
    <LibraryBridge.Provider value={value}>
      {children}
      {again && (
        <Dialog
          title="Sign in again to add a passkey"
          close={() => {
            ask(undefined);
            fail('');
          }}
          actions={
            <button
              className="btn btn--primary"
              onClick={async () => {
                try {
                  sessionStorage.setItem(
                    returnKey,
                    new URL(reviewUrl(location.origin, again)).hash,
                  );
                  unwrap(
                    await signInAgain({
                      view: 'dashboard',
                      section: 'library',
                      page: again.action === 'approve' ? 'changes' : 'history',
                    }),
                  );
                } catch (e) {
                  sessionStorage.removeItem(returnKey);
                  fail(e instanceof Error ? e.message : 'Sign in again.');
                }
              }}
            >
              Sign in
            </button>
          }
        >
          {error && <div role="alert">{error}</div>}
        </Dialog>
      )}
    </LibraryBridge.Provider>
  );
}
