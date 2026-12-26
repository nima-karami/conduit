import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { cancelDocFocus } from '../editor/focus-targets';
import { log } from '../log';
import {
  type ApplyResult,
  canBack,
  canForward,
  EMPTY_NAV,
  forget as forgetEntries,
  type NavOps,
  type NavState,
  record,
  replaceCurrent,
  traverse,
  updateCurrent,
} from './nav-history';

export interface NavHistoryDeps<E> {
  /** The active view as an entry, with the live cursor for a file; null for a Terminal tab / no doc (F3). */
  currentEntry(): E | null;
  /** Sync liveness (spec §2.4): an unopened file is only tentatively live; `apply` probes it. */
  isLive(e: E): boolean;
  /** The entry is what the user is looking at right now: a step never lands there (§2.3). */
  isOnScreen(e: E): boolean;
  apply(e: E): Promise<ApplyResult>;
}

export interface NavHistory<E> {
  state: NavState<E>;
  recordNav(to: E): void;
  recordJump(from: E, to: E): void;
  replaceStop(to: E): void;
  goBack(): void;
  goForward(): void;
  /** Drops every entry `gone` names. */
  forget(gone: (e: E) => boolean): void;
}

type Op = () => void | Promise<void>;

/** Whether a step in `dir` would land anywhere, judged the way `goBack`/`goForward` step. */
export function canNavigate<E>(
  s: NavState<E>,
  deps: NavHistoryDeps<E>,
  ops: NavOps<E>,
  dir: -1 | 1,
): boolean {
  const live = deps.currentEntry();
  const st = live ? updateCurrent(s, live, ops) : s;
  return (dir === -1 ? canBack : canForward)(st, deps.isLive, deps.isOnScreen);
}

/**
 * Back/Forward (docs/specs/archive/2026-09-22-editor-nav-history.md). Recording is imperative —
 * producers call recordNav/recordJump at the user-intent site — and every record and apply runs
 * through one serial queue, so an apply's own landing can never interleave with another op.
 */
export function useNavHistory<E>(
  deps: RefObject<NavHistoryDeps<E>>,
  ops: NavOps<E>,
): NavHistory<E> {
  const [state, setState] = useState<NavState<E>>(EMPTY_NAV);
  const stateRef = useRef<NavState<E>>(EMPTY_NAV);
  const queue = useRef<Op[]>([]);
  const draining = useRef(false);

  // An apply's activation is React state; the deps read it through refs the app refreshes on
  // render. The op after an apply must see that landing, or a rapid second Back judges "what is
  // on screen" from the pre-apply view and lands on the same entry again.
  const [, setRenderTick] = useState(0);
  const commitWaiters = useRef<(() => void)[]>([]);
  useLayoutEffect(() => {
    const waiters = commitWaiters.current;
    commitWaiters.current = [];
    for (const resolve of waiters) resolve();
  });
  const nextCommit = useCallback(
    () =>
      new Promise<void>((resolve) => {
        commitWaiters.current.push(resolve);
        setRenderTick((n) => n + 1);
      }),
    [],
  );

  const commit = useCallback((s: NavState<E>) => {
    stateRef.current = s;
    setState(s);
  }, []);

  // Runs synchronously while ops are sync, so an idle-queue record lands before the caller's
  // next statement; only an apply's await yields.
  const drain = useCallback(async () => {
    draining.current = true;
    for (let op = queue.current.shift(); op; op = queue.current.shift()) {
      const before = stateRef.current;
      try {
        const pending = op();
        if (pending instanceof Promise) await pending;
      } catch (err) {
        log.error('nav', 'history op failed', { error: String(err) });
        commit(before);
      }
    }
    draining.current = false;
  }, [commit]);

  const enqueue = useCallback(
    (op: Op) => {
      queue.current.push(op);
      if (!draining.current) void drain();
    },
    [drain],
  );

  const recordNav = useCallback(
    (to: E) => {
      const from = deps.current.currentEntry();
      cancelDocFocus();
      enqueue(() => commit(record(stateRef.current, from, to, ops)));
    },
    [deps, ops, enqueue, commit],
  );

  const recordJump = useCallback(
    (from: E, to: E) => {
      enqueue(() => commit(record(stateRef.current, from, to, ops)));
    },
    [ops, enqueue, commit],
  );

  const replaceStop = useCallback(
    (to: E) => {
      enqueue(() => commit(replaceCurrent(stateRef.current, to)));
    },
    [enqueue, commit],
  );

  const step = useCallback(
    (dir: -1 | 1) => {
      enqueue(async () => {
        const d = deps.current;
        const live = d.currentEntry();
        const st = live ? updateCurrent(stateRef.current, live, ops) : stateRef.current;
        commit(await traverse(st, dir, d.isLive, d.isOnScreen, d.apply));
        await nextCommit();
      });
    },
    [deps, ops, enqueue, commit, nextCommit],
  );

  const forget = useCallback(
    (gone: (e: E) => boolean) => {
      enqueue(() => commit(forgetEntries(stateRef.current, gone)));
    },
    [enqueue, commit],
  );

  const goBack = useCallback(() => step(-1), [step]);
  const goForward = useCallback(() => step(1), [step]);

  return { state, recordNav, recordJump, replaceStop, goBack, goForward, forget };
}
