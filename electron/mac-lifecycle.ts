// macOS window, Dock and update-quit behaviour, with Electron injected.
// See docs/specs/2026-12-18-mac-app.md §1 and §3.
import type { MacShellActions } from '../src/contracts/mac-shell';
import type { HostToWebview } from '../src/protocol';
import { planLayoutRestore, type WindowLayout } from '../src/window-registry';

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
  /** `before-quit-for-update`: the last moment every window still exists. */
  begin(): void;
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
  /** Closing hung windows can outlast the grant; its expiry must not unlock them. */
  endGrant(): void;
  /** Returns the disarm: a fallback left armed would destroy a window the user got back. */
  armCloseFallbacks(): () => void;
  reset(): void;
}): UpdateQuit {
  let state: 'idle' | 'installing' | 'committed' = 'idle';
  let disarm = () => {};
  return {
    begin() {
      // electron-updater emits this event itself on Windows and Linux. Electron emits it twice on
      // a Mac: on the request, and again once the windows are gone.
      if (d.platform !== 'darwin' || state !== 'idle') return;
      state = 'installing';
      d.save();
      d.setQuitting(true);
      d.endGrant();
      disarm = d.armCloseFallbacks();
    },
    inProgress: () => state === 'installing',
    committed() {
      state = 'committed';
    },
    failed() {
      if (state !== 'installing') return;
      state = 'idle';
      disarm();
      d.setQuitting(false);
      d.reset();
    },
  };
}

export interface ReadyQueue {
  post(windowId: number, m: HostToWebview): void;
  flush(windowId: number): void;
  drop(windowId: number): void;
}

/** Messages for a window that was just opened wait until its renderer subscribes. */
export function createReadyQueue(d: {
  isReady(windowId: number): boolean;
  send(windowId: number, m: HostToWebview): void;
}): ReadyQueue {
  const waiting = new Map<number, HostToWebview[]>();
  return {
    post(windowId, m) {
      if (d.isReady(windowId)) {
        d.send(windowId, m);
        return;
      }
      waiting.set(windowId, [...(waiting.get(windowId) ?? []), m]);
    },
    flush(windowId) {
      const messages = waiting.get(windowId) ?? [];
      waiting.delete(windowId);
      for (const m of messages) d.send(windowId, m);
    },
    drop(windowId) {
      waiting.delete(windowId);
    },
  };
}

export interface MacShellDeps {
  platform: string;
  /** The window commands go to: the focused one, else the last focused. */
  openWindow(): number | undefined;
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
  return {
    ensureWindow,
    activated() {
      ensureWindow();
    },
    newWindow() {
      if (d.openWindow() === undefined) ensureWindow();
      else d.spawnEmpty();
    },
    openConduit() {
      const open = d.openWindow();
      if (open === undefined) ensureWindow();
      else d.show(open);
    },
    runCommand(command) {
      const open = d.openWindow();
      const target = open ?? ensureWindow();
      if (target === undefined) return;
      // A click can come from the status icon with Conduit behind other apps.
      if (open !== undefined && !command.byKey) d.show(open);
      d.post(target, { type: 'menu:command', ...command });
    },
    checkForUpdates() {
      ensureWindow();
      d.checkForUpdate();
    },
    openExternal: d.openExternal,
    stopAllAgents: d.stopAllAgents,
    quit: d.quit,
  };
}
