import { describe, expect, it, vi } from 'vitest';
import { MENU_COMMAND_IDS } from '../../../../packages/workspace/contracts/mac-shell';
import type { HostToWebview } from '../../../../packages/workspace/protocol';
import type { WindowLayout } from '../../../../packages/workspace/workbench/window-registry';
import {
  createExtraWindowOpener,
  createHeldLayout,
  createLastWindowClose,
  createMacShell,
  createPendingActivations,
  createReadyQueue,
  createUpdateQuit,
  keepsSessionsOnClose,
  type MacShellDeps,
  type WindowSnapshot,
} from './mac-lifecycle';

describe('last-window close', () => {
  it.each([
    ['darwin', 1, true],
    ['darwin', 2, false],
    ['win32', 1, false],
    ['linux', 1, false],
  ])('%s with %i open window(s) keeps sessions: %s', (platform, open, keeps) => {
    expect(keepsSessionsOnClose(platform, open)).toBe(keeps);
  });
});

describe('a close decided while windows come and go', () => {
  const setup = (platform: string, open: number) => {
    const state = { open };
    return { state, close: createLastWindowClose({ platform, openWindows: () => state.open }) };
  };

  it('keeps the sessions of the last window', () => {
    const { close } = setup('darwin', 1);
    expect(close.asked(1)).toBe(true);
    expect(close.proceed(1)).toBe('keep');
  });

  it('asks again when another window opened, since the first ask counted no agents', () => {
    const { state, close } = setup('darwin', 1);
    close.asked(1);
    state.open = 2;
    expect(close.proceed(1)).toBe('askAgain');
    expect(close.asked(1)).toBe(false);
    expect(close.proceed(1)).toBe('end');
  });

  it('keeps the sessions when the other window went away after the ask', () => {
    const { state, close } = setup('darwin', 2);
    expect(close.asked(1)).toBe(false);
    state.open = 1;
    expect(close.proceed(1)).toBe('keep');
  });

  it.each(['win32', 'linux'])('always ends them on %s', (platform) => {
    const { close } = setup(platform, 1);
    expect(close.asked(1)).toBe(false);
    expect(close.proceed(1)).toBe('end');
  });
});

const bounds = (x: number) => ({ x, y: 0, width: 800, height: 600 });
const win = (windowId: number, ...sessionIds: string[]): WindowSnapshot => ({
  windowId,
  layout: { bounds: bounds(windowId), sessionIds },
});

function heldSetup(initial: WindowSnapshot[], unowned: string[] = []) {
  const state = { live: initial, unowned };
  const open = vi.fn<(plan: WindowLayout[]) => void>();
  const held = createHeldLayout({
    snapshot: () => state.live,
    isOpen: (id) => state.live.some((w) => w.windowId === id),
    unownedSessions: () => state.unowned,
    open,
  });
  return { state, open, held };
}

describe('held layout', () => {
  it('reopens the closed window with its bounds and sessions, adopting ones opened since', () => {
    const { state, open, held } = heldSetup([win(1, 'a', 'gone')]);
    held.hold();
    state.live = [];
    state.unowned = ['a', 'new'];
    held.reopen();
    expect(open).toHaveBeenCalledExactlyOnceWith([{ bounds: bounds(1), sessionIds: ['a', 'new'] }]);
  });

  it('is not overwritten by a second hold after the windows are gone', () => {
    const { state, open, held } = heldSetup([win(1, 'a'), win(2, 'b')]);
    held.hold();
    state.live = [];
    held.hold();
    expect(held.current().map((l) => l.sessionIds)).toEqual([['a'], ['b']]);
    state.unowned = ['a', 'b'];
    held.reopen();
    expect(open.mock.calls[0][0].map((l) => l.sessionIds)).toEqual([['a'], ['b']]);
  });

  it('reopens only the windows that closed', () => {
    const { state, open, held } = heldSetup([win(1, 'a'), win(2, 'b')]);
    held.hold();
    state.live = [win(1, 'a')];
    state.unowned = ['b'];
    expect(held.current().map((l) => l.sessionIds)).toEqual([['a'], ['b']]);
    held.reopen();
    expect(open).toHaveBeenCalledExactlyOnceWith([{ bounds: bounds(2), sessionIds: ['b'] }]);
  });

  it('lists a window once while it is still closing', () => {
    const live = [win(1, 'a')];
    const held = createHeldLayout({
      snapshot: () => live,
      isOpen: () => false,
      unownedSessions: () => [],
      open: vi.fn(),
    });
    held.hold();
    expect(held.current()).toEqual([live[0].layout]);
  });

  it('opens nothing when every window is still there', () => {
    const { open, held } = heldSetup([win(1, 'a')]);
    held.hold();
    held.reopen();
    expect(open).not.toHaveBeenCalled();
  });

  it('opens one window when nothing was held', () => {
    const { open, held } = heldSetup([], ['a']);
    held.reopen();
    expect(open.mock.calls[0][0].map((l) => l.sessionIds)).toEqual([['a']]);
  });

  it('release drops the layout and says whether there was one', () => {
    const { state, held } = heldSetup([win(1, 'a')]);
    held.hold();
    state.live = [];
    expect(held.release()).toBe(true);
    expect(held.current()).toEqual([]);
    expect(held.release()).toBe(false);
  });
});

/**
 * Electron 43.8.3 on a Mac (auto_updater_mac.mm): an install asked for while windows are open closes
 * them and installs from a window-all-closed observer that is never removed.
 */
function fakeMac(
  openWindows: number,
  opts: { hung?: boolean; accepted?: boolean; platform?: string } = {},
) {
  const state = { open: openWindows, installs: 0 };
  const allClosed: Array<() => void> = [];
  const closeOne = () => {
    state.open -= 1;
    if (state.open === 0) for (const observer of [...allClosed]) observer();
  };
  const closeAll = () => {
    for (let n = state.open; n > 0; n--) closeOne();
  };
  const nativeInstall = () => {
    if (state.open === 0) {
      state.installs += 1;
      return;
    }
    allClosed.push(nativeInstall);
    closeAll();
  };
  const calls: string[] = [];
  const quit = createUpdateQuit({
    platform: opts.platform ?? 'darwin',
    setQuitting: (on) => calls.push(`quitting:${on}`),
    save: () => calls.push(`save:${state.open}`),
    openWindows: () => state.open,
    closeWindows: () => {
      calls.push('closeWindows');
      if (!opts.hung) closeAll();
    },
    install: () => {
      calls.push(`install:${state.open}`);
      if (opts.accepted === false) return false;
      nativeInstall();
      return true;
    },
    reset: () => {
      calls.push('reset');
      state.open = 1;
    },
  });
  allClosed.push(() => quit.windowsClosed());
  return { state, calls, quit, closeOne, closeAll };
}

describe('update quit', () => {
  it('saves while the windows exist, closes them, and installs once none is left', () => {
    const { state, calls, quit } = fakeMac(2);
    quit.begin();
    expect(calls).toEqual(['save:2', 'quitting:true', 'closeWindows', 'install:0']);
    expect(state.installs).toBe(1);
    expect(quit.inProgress()).toBe(true);
  });

  it('installs at once with no window open', () => {
    const { state, calls, quit } = fakeMac(0);
    quit.begin();
    expect(calls).toEqual(['save:0', 'quitting:true', 'install:0']);
    expect(state.installs).toBe(1);
  });

  it('waits for the last window, and asks once however often it is told to begin', () => {
    const { state, calls, quit, closeOne } = fakeMac(2, { hung: true });
    quit.begin();
    quit.begin();
    closeOne();
    expect(state.installs).toBe(0);
    expect(quit.inProgress()).toBe(true);
    closeOne();
    expect(state.installs).toBe(1);
    expect(calls.filter((c) => c === 'closeWindows')).toHaveLength(1);
  });

  it('after a failed install, closing the last window later installs nothing', () => {
    const { state, quit, closeAll } = fakeMac(1);
    quit.begin();
    quit.failed();
    expect(state).toEqual({ open: 1, installs: 1 });
    closeAll();
    expect(state).toEqual({ open: 0, installs: 1 });
    expect(quit.inProgress()).toBe(false);
  });

  it('brings the windows back once after a failed install, and can start again', () => {
    const { state, calls, quit } = fakeMac(1);
    quit.begin();
    calls.length = 0;
    quit.failed();
    quit.failed();
    expect(calls).toEqual(['quitting:false', 'reset']);
    quit.begin();
    expect(state.installs).toBe(2);
  });

  it('brings the windows back when the update is no longer there to install', () => {
    const { calls, quit } = fakeMac(1, { accepted: false });
    quit.begin();
    expect(calls.slice(-3)).toEqual(['install:0', 'quitting:false', 'reset']);
    expect(quit.inProgress()).toBe(false);
  });

  it('carries on closing when an error arrives before the install was asked for', () => {
    const { state, calls, quit, closeAll } = fakeMac(1, { hung: true });
    quit.begin();
    quit.failed();
    expect(calls).not.toContain('reset');
    closeAll();
    expect(state.installs).toBe(1);
  });

  it.each(['win32', 'linux'])('leaves the install to electron-updater on %s', (platform) => {
    const { calls, quit, closeAll } = fakeMac(1, { platform });
    quit.begin();
    closeAll();
    quit.failed();
    expect(calls).toEqual([]);
    expect(quit.inProgress()).toBe(false);
  });

  it('ignores errors and closing windows when no install is running, or after teardown', () => {
    const idle = fakeMac(1);
    idle.quit.failed();
    idle.closeAll();
    expect(idle.calls).toEqual([]);
    const torn = fakeMac(1, { hung: true });
    torn.quit.begin();
    torn.quit.committed();
    torn.calls.length = 0;
    torn.closeAll();
    torn.quit.failed();
    expect(torn.calls).toEqual([]);
  });
});

describe('pending activations', () => {
  const setup = (owner: number | undefined, listed = true) => {
    const state = { owner, listed };
    const post = vi.fn();
    const pending = createPendingActivations({
      ownerWindow: () => state.owner,
      isListed: () => state.listed,
      post,
    });
    return { state, post, pending };
  };
  const activate: HostToWebview = { type: 'activateSession', sessionId: 's' };

  it('waits for a window when the session opened with none, then activates once', () => {
    const { state, post, pending } = setup(undefined);
    pending.add('s');
    pending.flush();
    expect(post).not.toHaveBeenCalled();
    state.owner = 4;
    pending.flush();
    pending.flush();
    expect(post).toHaveBeenCalledExactlyOnceWith(4, activate);
  });

  it('waits until the session is listed, and forgets one that went away', () => {
    const { state, post, pending } = setup(4, false);
    pending.add('s');
    pending.flush();
    expect(post).not.toHaveBeenCalled();
    pending.forget('s');
    state.listed = true;
    pending.flush();
    expect(post).not.toHaveBeenCalled();
  });
});

describe('extra windows', () => {
  it('opens none once the app is quitting', () => {
    let quitting = false;
    const spawn = vi.fn(() => 'window');
    const openExtra = createExtraWindowOpener({ isQuitting: () => quitting, spawn });
    expect(openExtra()).toBe('window');
    quitting = true;
    expect(openExtra()).toBeUndefined();
    expect(spawn).toHaveBeenCalledOnce();
  });
});

describe('ready queue', () => {
  it('holds messages until the window is ready, then sends them once in order', () => {
    const ready = new Set<number>();
    const send = vi.fn();
    const queue = createReadyQueue({ isReady: (id) => ready.has(id), send });
    const m = (sessionId: string): HostToWebview => ({ type: 'activateSession', sessionId });
    queue.post(1, m('a'));
    queue.post(1, m('b'));
    queue.post(2, m('c'));
    expect(send).not.toHaveBeenCalled();
    ready.add(1);
    queue.flush(1);
    queue.flush(1);
    expect(send.mock.calls).toEqual([
      [1, m('a')],
      [1, m('b')],
    ]);
    queue.post(1, m('d'));
    expect(send).toHaveBeenLastCalledWith(1, m('d'));
    queue.drop(2);
    ready.add(2);
    queue.flush(2);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('holds a menu command past the first flush, until the window can run it', () => {
    let runsCommands = false;
    const send = vi.fn();
    const queue = createReadyQueue({
      isReady: (_id, m) => m.type !== 'menu:command' || runsCommands,
      send,
    });
    const command: HostToWebview = { type: 'menu:command', command: 'newSession', byKey: false };
    const activate: HostToWebview = { type: 'activateSession', sessionId: 'a' };
    queue.post(1, command);
    queue.post(1, activate);
    queue.flush(1);
    expect(send.mock.calls).toEqual([[1, activate]]);
    runsCommands = true;
    queue.flush(1);
    queue.flush(1);
    expect(send.mock.calls).toEqual([
      [1, activate],
      [1, command],
    ]);
  });

  it('forgets a command whose window closed before it could run', () => {
    let ready = false;
    const send = vi.fn();
    const queue = createReadyQueue({ isReady: () => ready, send });
    queue.post(1, { type: 'menu:command', command: 'newSession', byKey: false });
    queue.drop(1);
    ready = true;
    queue.flush(1);
    expect(send).not.toHaveBeenCalled();
  });
});

function shellSetup(open: number | undefined, over: Partial<MacShellDeps> = {}) {
  const state = { open, reported: true };
  const calls: unknown[][] = [];
  const log =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const shell = createMacShell({
    platform: 'darwin',
    openWindow: () => state.open,
    focusedWindow: () => state.open ?? null,
    isOpen: (id) => id === state.open,
    canRunCommands: () => state.reported,
    reopen: () => {
      calls.push(['reopen']);
      state.open = 9;
    },
    spawnEmpty: log('spawnEmpty'),
    show: log('show'),
    post: log('post'),
    checkForUpdate: log('checkForUpdate'),
    openExternal: log('openExternal'),
    stopAllAgents: log('stopAllAgents'),
    quit: log('quit'),
    ...over,
  });
  return { state, shell, calls };
}

describe('mac shell', () => {
  it('restores the layout on a Dock click only when no window is open', () => {
    const none = shellSetup(undefined);
    none.shell.activated();
    expect(none.calls).toEqual([['reopen'], ['show', 9]]);
    const open = shellSetup(1);
    open.shell.activated();
    expect(open.calls).toEqual([]);
  });

  it('opens an empty window beside others, and the last layout when there are none', () => {
    const open = shellSetup(1);
    open.shell.newWindow();
    expect(open.calls).toEqual([['spawnEmpty']]);
    const none = shellSetup(undefined);
    none.shell.newWindow();
    expect(none.calls).toEqual([['reopen'], ['show', 9]]);
  });

  it('opens a window before running a command, and leaves the focused one where it is', () => {
    const none = shellSetup(undefined);
    none.shell.runCommand({ command: 'openSettings', byKey: false });
    expect(none.calls).toEqual([
      ['reopen'],
      ['show', 9],
      ['post', 9, { type: 'menu:command', command: 'openSettings', byKey: false }],
    ]);
    const open = shellSetup(1);
    open.shell.runCommand({ command: 'save', byKey: true });
    expect(open.calls).toEqual([
      ['post', 1, { type: 'menu:command', command: 'save', byKey: true }],
    ]);
  });

  it.each(MENU_COMMAND_IDS.filter((id) => id !== 'newSession' && id !== 'openSettings'))(
    'drops %s unless the focused window is open and has reported',
    (command) => {
      const loading = shellSetup(1);
      loading.state.reported = false;
      const none = shellSetup(undefined);
      const behind = shellSetup(1, { focusedWindow: () => null });
      for (const { shell, calls } of [loading, none, behind]) {
        shell.runCommand({ command, byKey: true });
        shell.runCommand({ command, byKey: false });
        expect(calls).toEqual([]);
      }
    },
  );

  it.each(['newSession', 'openSettings', 'openAbout', 'openReleaseNotes'] as const)(
    '%s opens a window, or waits for one that is loading',
    (command) => {
      const posted = { type: 'menu:command', command, byKey: false };
      const none = shellSetup(undefined);
      none.shell.runCommand({ command, byKey: false });
      expect(none.calls).toEqual([['reopen'], ['show', 9], ['post', 9, posted]]);
      const loading = shellSetup(1);
      loading.state.reported = false;
      loading.shell.runCommand({ command, byKey: false });
      expect(loading.calls).toEqual([['post', 1, posted]]);
    },
  );

  it.each([true, false])(
    'shows the window when none has focus, as when all are minimized (byKey %s)',
    (byKey) => {
      const { shell, calls } = shellSetup(1, { focusedWindow: () => null });
      shell.runCommand({ command: 'openSettings', byKey });
      expect(calls).toEqual([
        ['show', 1],
        ['post', 1, { type: 'menu:command', command: 'openSettings', byKey }],
      ]);
    },
  );

  it.each(['newSession', 'closeTab'] as const)(
    'drops %s when the focused window is closing, and never hands it to another',
    (command) => {
      const { shell, calls } = shellSetup(2, { focusedWindow: () => 1 });
      shell.runCommand({ command, byKey: true });
      expect(calls).toEqual([]);
    },
  );

  it('opens a window for an update check, so its result is visible', () => {
    const { shell, calls } = shellSetup(undefined);
    shell.checkForUpdates();
    expect(calls).toEqual([['reopen'], ['show', 9], ['checkForUpdate']]);
  });

  it('fronts the open window for a file, and returns the one it goes to', () => {
    const open = shellSetup(1);
    expect(open.shell.frontWindow()).toBe(1);
    expect(open.calls).toEqual([['show', 1]]);
    const none = shellSetup(undefined);
    expect(none.shell.frontWindow()).toBe(9);
    expect(none.calls).toEqual([['reopen'], ['show', 9]]);
  });

  it('does nothing while an install is closing the windows', () => {
    const { shell, calls } = shellSetup(undefined, { reopen: () => {} });
    shell.activated();
    shell.openConduit();
    shell.runCommand({ command: 'newSession', byKey: false });
    shell.newWindow();
    // A check would replace the accepted update that is about to be installed.
    shell.checkForUpdates();
    expect(calls).toEqual([]);
  });

  it.each(['win32', 'linux'])('never opens a window by itself on %s', (platform) => {
    const { shell, calls } = shellSetup(undefined, { platform });
    expect(shell.ensureWindow()).toBeUndefined();
    shell.activated();
    expect(calls).toEqual([]);
  });
});
