// macOS window, Dock and update-quit behaviour, with Electron injected.
// See docs/specs/archive/2026-12-18-mac-app.md §1 and §3.
import type { MacShellActions, MenuCommand } from '@conduit/workspace/contracts/mac-shell';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { planLayoutRestore, type WindowLayout } from '@conduit/workspace/workbench/window-registry';

/** On a Mac the app outlives its last window, so that close ends nothing. */
export function keepsSessionsOnClose(platform: string, openWindows: number): boolean {
  return platform === 'darwin' && openWindows === 1;
}

export interface LastWindowClose {
  /** True when closing the window ends no session, so its ask must not count any. */
  asked(windowId: number): boolean;
  proceed(windowId: number): 'keep' | 'end' | 'askAgain';
}

export function createLastWindowClose(d: {
  platform: string;
  openWindows(): number;
}): LastWindowClose {
  const keeps = () => keepsSessionsOnClose(d.platform, d.openWindows());
  const askedToKeep = new Set<number>();
  return {
    asked(windowId) {
      if (keeps()) askedToKeep.add(windowId);
      else askedToKeep.delete(windowId);
      return askedToKeep.has(windowId);
    },
    proceed(windowId) {
      const promised = askedToKeep.delete(windowId);
      if (keeps()) return 'keep';
      // A window opened during the ask, so this close would now end agents it never mentioned.
      return promised ? 'askAgain' : 'end';
    },
  };
}

export interface WindowSnapshot {
  windowId: number;
  layout: WindowLayout;
}

export interface HeldLayout {
  /** Call while the windows still exist; with none left it keeps the earlier snapshot. */
  hold(): void;
  /** The layout to write to disk: the open windows plus the held ones that closed. */
  current(): WindowLayout[];
  /** Opens the held windows that closed. With no window open it always opens one. */
  reopen(): void;
  /** Forgets the held layout; true when it named a closed window. */
  release(): boolean;
}

export function createHeldLayout(d: {
  snapshot(): WindowSnapshot[];
  isOpen(windowId: number): boolean;
  /** Sessions whose owner window is gone, or that never had one. */
  unownedSessions(): string[];
  /** Opens each window and assigns its sessions before its renderer can ask for state. */
  open(plan: WindowLayout[]): void;
}): HeldLayout {
  let held: WindowSnapshot[] = [];
  const closed = () => held.filter((w) => !d.isOpen(w.windowId)).map((w) => w.layout);
  return {
    hold() {
      const now = d.snapshot();
      if (now.length > 0) held = now;
    },
    current() {
      const live = d.snapshot();
      const gone = held.filter((w) => !live.some((l) => l.windowId === w.windowId));
      return [...live, ...gone].map((w) => w.layout);
    },
    reopen() {
      const missing = closed();
      held = [];
      if (missing.length === 0 && d.snapshot().some((w) => d.isOpen(w.windowId))) return;
      d.open(planLayoutRestore(missing, d.unownedSessions()));
    },
    release() {
      const had = closed().length > 0;
      held = [];
      return had;
    },
  };
}

export interface UpdateQuit {
  /** The guard proceeded: closes every window, then installs once none is left. */
  begin(): void;
  windowsClosed(): void;
  inProgress(): boolean;
  /** Teardown ran, so there is nothing left to go back to. */
  committed(): void;
  /** The native updater reported an error. */
  failed(): void;
}

export function createUpdateQuit(d: {
  platform: string;
  setQuitting(on: boolean): void;
  save(): void;
  openWindows(): number;
  /** With the close fallback armed, so a hung window cannot hold up the install. */
  closeWindows(): void;
  /** False when there was nothing to install. */
  install(): boolean;
  reset(): void;
}): UpdateQuit {
  let state: 'idle' | 'closing' | 'installing' | 'committed' = 'idle';
  const failed = () => {
    // An earlier error belongs to a background check; the install itself has yet to be asked for.
    if (state !== 'installing') return;
    state = 'idle';
    d.setQuitting(false);
    d.reset();
  };
  const windowsClosed = () => {
    if (state !== 'closing') return;
    state = 'installing';
    if (!d.install()) failed();
  };
  return {
    begin() {
      if (d.platform !== 'darwin' || state !== 'idle') return;
      state = 'closing';
      d.save();
      d.setQuitting(true);
      // Asked with windows open, Electron 43.8.3 installs from a window-all-closed observer it never
      // removes: after a failed install, the next last-window close would install again.
      if (d.openWindows() === 0) windowsClosed();
      else d.closeWindows();
    },
    windowsClosed,
    inProgress: () => state === 'closing' || state === 'installing',
    committed() {
      state = 'committed';
    },
    failed,
  };
}

export interface ReadyQueue {
  post(windowId: number, m: HostToWebview): void;
  flush(windowId: number): void;
  drop(windowId: number): void;
}

/** Messages for a window that was just opened wait until its renderer can act on them. */
export function createReadyQueue(d: {
  isReady(windowId: number, m: HostToWebview): boolean;
  send(windowId: number, m: HostToWebview): void;
}): ReadyQueue {
  const waiting = new Map<number, HostToWebview[]>();
  return {
    post(windowId, m) {
      if (d.isReady(windowId, m)) {
        d.send(windowId, m);
        return;
      }
      waiting.set(windowId, [...(waiting.get(windowId) ?? []), m]);
    },
    flush(windowId) {
      const messages = waiting.get(windowId) ?? [];
      const later = messages.filter((m) => !d.isReady(windowId, m));
      if (later.length > 0) waiting.set(windowId, later);
      else waiting.delete(windowId);
      for (const m of messages) if (!later.includes(m)) d.send(windowId, m);
    },
    drop(windowId) {
      waiting.delete(windowId);
    },
  };
}

/** For windows the user asks for: one opened during a quit would hold the quit up. */
export function createExtraWindowOpener<W>(d: {
  isQuitting(): boolean;
  spawn(): W;
}): () => W | undefined {
  return () => (d.isQuitting() ? undefined : d.spawn());
}

export interface PendingActivations {
  add(sessionId: string): void;
  forget(sessionId: string): void;
  flush(): void;
}

/** Sessions an agent opened with focus: activated once listed, in a window that exists. */
export function createPendingActivations(d: {
  ownerWindow(sessionId: string): number | undefined;
  isListed(sessionId: string): boolean;
  post(windowId: number, m: HostToWebview): void;
}): PendingActivations {
  const pending = new Set<string>();
  return {
    add(sessionId) {
      pending.add(sessionId);
    },
    forget(sessionId) {
      pending.delete(sessionId);
    },
    flush() {
      for (const sessionId of pending) {
        const owner = d.ownerWindow(sessionId);
        if (owner === undefined || !d.isListed(sessionId)) continue;
        pending.delete(sessionId);
        d.post(owner, { type: 'activateSession', sessionId });
      }
    },
  };
}

/** The only commands that may open a window or wait for one to load. */
const OPENS_WINDOW: readonly MenuCommand['command'][] = [
  'newSession',
  'openSettings',
  'openAbout',
  'openReleaseNotes',
];

export interface MacShellDeps {
  platform: string;
  /** The window commands go to: the focused one, else the last focused. None while quitting. */
  openWindow(): number | undefined;
  /** The window that has focus, closing or not. */
  focusedWindow(): number | null;
  /** False for a window that is closing. */
  isOpen(windowId: number): boolean;
  /** Its renderer has reported its menu state. */
  canRunCommands(windowId: number): boolean;
  /** Restores the last layout; opens nothing while the app is quitting. */
  reopen(): void;
  spawnEmpty(): void;
  show(windowId: number): void;
  /** Waits for the window's renderer when it was just opened. */
  post(windowId: number, m: HostToWebview): void;
  checkForUpdate(): void;
  openExternal(url: string): void;
  stopAllAgents(): void;
  quit(): void;
}

export interface MacShell extends MacShellActions {
  /** The Dock icon was clicked, or the app came to the front. */
  activated(): void;
  /** The open window, or on a Mac the one restored because there was none. */
  ensureWindow(): number | undefined;
  /** The same window, restored, shown and focused. */
  frontWindow(): number | undefined;
}

export function createMacShell(d: MacShellDeps): MacShell {
  const ensureWindow = (): number | undefined => {
    const open = d.openWindow();
    if (open !== undefined || d.platform !== 'darwin') return open;
    d.reopen();
    const opened = d.openWindow();
    if (opened !== undefined) d.show(opened);
    return opened;
  };
  const frontWindow = (): number | undefined => {
    const open = d.openWindow();
    if (open === undefined) return ensureWindow();
    d.show(open);
    return open;
  };
  return {
    ensureWindow,
    frontWindow,
    activated() {
      ensureWindow();
    },
    newWindow() {
      if (d.openWindow() === undefined) ensureWindow();
      else d.spawnEmpty();
    },
    openConduit() {
      frontWindow();
    },
    runCommand(command) {
      const focused = d.focusedWindow();
      if (focused !== null && !d.isOpen(focused)) return;
      if (!OPENS_WINDOW.includes(command.command)) {
        if (focused !== null && d.canRunCommands(focused))
          d.post(focused, { type: 'menu:command', ...command });
        return;
      }
      const open = d.openWindow();
      const target = open ?? ensureWindow();
      if (target === undefined) return;
      // Every window is minimized, or Conduit is behind other apps and this is the status icon.
      if (open !== undefined && focused === null) d.show(open);
      d.post(target, { type: 'menu:command', ...command });
    },
    checkForUpdates() {
      if (ensureWindow() !== undefined) d.checkForUpdate();
    },
    openExternal: d.openExternal,
    stopAllAgents: d.stopAllAgents,
    quit: d.quit,
  };
}
