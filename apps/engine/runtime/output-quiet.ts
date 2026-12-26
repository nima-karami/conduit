import type { RuntimeEvent } from '@conduit/workspace/contracts/terminal-runtime';

export interface OutputQuietDeps {
  on(listener: (e: RuntimeEvent) => void): () => void;
  now(): number;
  setTimer(ms: number, fn: () => void): unknown;
  clearTimer(handle: unknown): void;
}

export interface OutputQuiet {
  wait(sessionId: string, quietMs: number, maxMs: number): Promise<void>;
  dispose(): void;
}

interface Waiter {
  /** When the session's first output after the call arrived; quiet is only counted from it. */
  heard: number | undefined;
  quietMs: number;
  resolve: () => void;
  quietTimer: unknown;
  maxTimer: unknown;
}

interface SessionWaits {
  waiters: Set<Waiter>;
  lastData?: number;
}

// see spec 2026-11-13-scheduler-auto-resume R5
export function createOutputQuiet(deps: OutputQuietDeps): OutputQuiet {
  const sessions = new Map<string, SessionWaits>();

  const settle = (sessionId: string, session: SessionWaits, w: Waiter) => {
    if (!session.waiters.delete(w)) return;
    if (session.waiters.size === 0) sessions.delete(sessionId);
    deps.clearTimer(w.quietTimer);
    deps.clearTimer(w.maxTimer);
    w.resolve();
  };

  const arm = (sessionId: string, session: SessionWaits, w: Waiter) => {
    deps.clearTimer(w.quietTimer);
    // Silence before the CLI answers the write is not an echo that finished: a CLI can take
    // longer than quietMs to read a long paste, and an Enter sent then arrives with it.
    if (w.heard === undefined) return;
    const last = Math.max(w.heard, session.lastData ?? w.heard);
    const remaining = last + w.quietMs - deps.now();
    if (remaining <= 0) {
      settle(sessionId, session, w);
      return;
    }
    w.quietTimer = deps.setTimer(remaining, () => arm(sessionId, session, w));
  };

  const unsubscribe = deps.on((e) => {
    if (e.type === 'data' || e.type === 'exit') {
      // Most output is unrelated to a wait, and a retired PTY may never emit exit.
      const session = sessions.get(e.sessionId);
      if (!session) return;
      if (e.type === 'exit') {
        session.lastData = undefined;
        return;
      }
      session.lastData = deps.now();
      for (const w of session.waiters) {
        if (w.heard !== undefined) continue;
        w.heard = session.lastData;
        arm(e.sessionId, session, w);
      }
    }
  });

  return {
    wait(sessionId, quietMs, maxMs) {
      const session = sessions.get(sessionId) ?? { waiters: new Set<Waiter>() };
      sessions.set(sessionId, session);
      return new Promise<void>((resolve) => {
        const w: Waiter = {
          heard: undefined,
          quietMs,
          resolve,
          quietTimer: undefined,
          maxTimer: undefined,
        };
        session.waiters.add(w);
        w.maxTimer = deps.setTimer(maxMs, () => settle(sessionId, session, w));
      });
    },
    dispose() {
      unsubscribe();
      for (const [sessionId, session] of sessions) {
        for (const w of session.waiters) settle(sessionId, session, w);
      }
    },
  };
}
