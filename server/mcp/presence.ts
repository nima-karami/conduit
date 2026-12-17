import type { AttentionPort } from '../../src/contracts/server-ports';
import type { WindowPresence } from '../../src/contracts/server-protocol';

/** The app connection a presence came from; the server's C2 peer object. */
export type AppConnection = object;

export interface PresenceMirror {
  update(conn: AppConnection, windows: readonly WindowPresence[]): void;
  /** An app disconnect is not a window reset: its asks wait out their budget (REQ-D21c). */
  disconnect(conn: AppConnection): void;
  ownerWindowOf(sessionId: string): number | null;
  windowReady(windowId: number): boolean;
  sessionShown(sessionId: string): boolean;
  onScreen(windowId: number, sessionId: string): boolean;
  /** The app's own id for a namespaced one; null once that window or its connection is gone. */
  localOf(windowId: number): { conn: AppConnection; windowId: number } | null;
  /** The namespaced id of an app's window that a presence named; null otherwise. */
  windowIdOf(conn: AppConnection, windowId: number): number | null;
  /** Whether any app connection is still known. */
  connected(): boolean;
}

interface Known {
  conn: AppConnection;
  local: number;
  state: WindowPresence | undefined;
}

/**
 * The server's view of the app's windows (F7, C2 WindowPresence), keyed by C2 connection: every id
 * the host and AttentionPort see is namespaced, so two apps' window 1 never meet. The host's window
 * events are derived here: a session's owner changing between two updates is a move, a window gone
 * or no longer ready is a reset.
 */
export function createPresenceMirror(deps: {
  attention: Pick<AttentionPort, 'setVisible' | 'dropWindow' | 'clearAll'>;
  onSessionMoved(sessionId: string): void;
  onWindowReset(windowId: number): void;
  onReadyChange(): void;
}): PresenceMirror {
  const sameSessions = (left: readonly string[], right: readonly string[]) =>
    left.length === right.length && left.every((id, index) => id === right[index]);

  const ids = new Map<AppConnection, Map<number, number>>();
  const windows = new Map<number, Known>();
  let nextId = 1;

  const globalOf = (conn: AppConnection, local: number): number => {
    let byLocal = ids.get(conn);
    if (!byLocal) {
      byLocal = new Map();
      ids.set(conn, byLocal);
    }
    let g = byLocal.get(local);
    if (g === undefined) {
      g = nextId++;
      byLocal.set(local, g);
      windows.set(g, { conn, local, state: undefined });
    }
    return g;
  };

  const ownerWindowOf = (sessionId: string): number | null => {
    for (const [g, w] of windows) if (w.state?.ownedSessionIds.includes(sessionId)) return g;
    return null;
  };
  const owners = (): Map<string, number> => {
    const out = new Map<string, number>();
    for (const [g, w] of windows)
      for (const s of w.state?.ownedSessionIds ?? []) if (!out.has(s)) out.set(s, g);
    return out;
  };

  const forget = (conn: AppConnection, g: number) => {
    windows.delete(g);
    const byLocal = ids.get(conn);
    const local = [...(byLocal ?? [])].find(([, id]) => id === g)?.[0];
    if (local !== undefined) byLocal?.delete(local);
  };

  return {
    update(conn, next) {
      const before = owners();
      const seen = new Set<number>();
      const resets: number[] = [];
      let readyChanged = false;
      for (const p of next) {
        const g = globalOf(conn, p.windowId);
        seen.add(g);
        const w = windows.get(g);
        if (!w) continue;
        const previous = w.state;
        if (previous?.ready && !p.ready) resets.push(g);
        if (
          (previous?.ready === true) !== p.ready ||
          (previous?.ready &&
            p.ready &&
            (!sameSessions(previous.visibleSessionIds, p.visibleSessionIds) ||
              !sameSessions(previous.ownedSessionIds, p.ownedSessionIds)))
        ) {
          readyChanged = true;
        }
        w.state = p;
        deps.attention.setVisible(g, p.visibleSessionIds);
      }
      for (const [g, w] of [...windows]) {
        if (w.conn !== conn || seen.has(g)) continue;
        if (w.state) resets.push(g);
        if (w.state?.ready) readyChanged = true;
        forget(conn, g);
        deps.attention.dropWindow(g);
      }
      for (const g of resets) deps.onWindowReset(g);
      const after = owners();
      for (const [s, was] of before) {
        const now = after.get(s);
        if (now !== undefined && now !== was) deps.onSessionMoved(s);
      }
      if (readyChanged) deps.onReadyChange();
    },

    disconnect(conn) {
      let readyChanged = false;
      for (const [g, w] of [...windows]) {
        if (w.conn !== conn) continue;
        if (w.state?.ready) readyChanged = true;
        windows.delete(g);
        deps.attention.dropWindow(g);
      }
      ids.delete(conn);
      if (ids.size === 0) deps.attention.clearAll();
      if (readyChanged) deps.onReadyChange();
    },

    ownerWindowOf,
    windowReady: (g) => windows.get(g)?.state?.ready === true,
    sessionShown: (sessionId) =>
      [...windows.values()].some(
        ({ state }) => state?.ready === true && state.visibleSessionIds.includes(sessionId),
      ),
    onScreen: (g, sessionId) => {
      const s = windows.get(g)?.state;
      return s?.ready === true && s.visibleSessionIds.includes(sessionId);
    },
    localOf: (g) => {
      const w = windows.get(g);
      return w ? { conn: w.conn, windowId: w.local } : null;
    },
    windowIdOf: (conn, local) => ids.get(conn)?.get(local) ?? null,
    connected: () => ids.size > 0,
  };
}
