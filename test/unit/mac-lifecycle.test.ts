import { describe, expect, it, vi } from 'vitest';
import {
  createHeldLayout,
  createLastWindowClose,
  createMacShell,
  createReadyQueue,
  createUpdateQuit,
  keepsSessionsOnClose,
  type MacShellDeps,
  type WindowSnapshot,
} from '../../electron/mac-lifecycle';
import type { HostToWebview } from '../../src/protocol';
import type { WindowLayout } from '../../src/window-registry';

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

function quitSetup(platform = 'darwin') {
  const calls: string[] = [];
  const quit = createUpdateQuit({
    platform,
    setQuitting: (on) => calls.push(`quitting:${on}`),
    save: () => calls.push('save'),
    endGrant: () => calls.push('endGrant'),
    armCloseFallbacks: () => {
      calls.push('arm');
      return () => calls.push('disarm');
    },
    reset: () => calls.push('reset'),
  });
  return { calls, quit };
}

describe('update quit', () => {
  it('saves and marks quitting once, though Electron emits the event twice', () => {
    const { calls, quit } = quitSetup();
    quit.begin();
    quit.begin();
    expect(calls).toEqual(['save', 'quitting:true', 'endGrant', 'arm']);
    expect(quit.inProgress()).toBe(true);
  });

  it.each(['win32', 'linux'])('ignores the event on %s', (platform) => {
    const { calls, quit } = quitSetup(platform);
    quit.begin();
    quit.failed();
    expect(calls).toEqual([]);
    expect(quit.inProgress()).toBe(false);
  });

  it('resets once after a failed install, and can start again', () => {
    const { calls, quit } = quitSetup();
    quit.begin();
    calls.length = 0;
    quit.failed();
    quit.failed();
    expect(calls).toEqual(['disarm', 'quitting:false', 'reset']);
    expect(quit.inProgress()).toBe(false);
    calls.length = 0;
    quit.begin();
    expect(calls).toContain('save');
  });

  it('ignores an updater error when no install is running or after teardown', () => {
    const { calls, quit } = quitSetup();
    quit.failed();
    expect(calls).toEqual([]);
    quit.begin();
    calls.length = 0;
    quit.committed();
    quit.failed();
    expect(calls).toEqual([]);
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
});

function shellSetup(open: number | undefined, over: Partial<MacShellDeps> = {}) {
  const state = { open };
  const calls: unknown[][] = [];
  const log =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const shell = createMacShell({
    platform: 'darwin',
    openWindow: () => state.open,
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
  return { shell, calls };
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

  it('opens a window before running a command, and a key press does not raise one', () => {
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

  it('opens a window for an update check, so its result is visible', () => {
    const { shell, calls } = shellSetup(undefined);
    shell.checkForUpdates();
    expect(calls).toEqual([['reopen'], ['show', 9], ['checkForUpdate']]);
  });

  it('does nothing while an install is closing the windows', () => {
    const { shell, calls } = shellSetup(undefined, { reopen: () => {} });
    shell.activated();
    shell.openConduit();
    shell.runCommand({ command: 'newSession', byKey: false });
    expect(calls).toEqual([]);
  });

  it.each(['win32', 'linux'])('never opens a window by itself on %s', (platform) => {
    const { shell, calls } = shellSetup(undefined, { platform });
    expect(shell.ensureWindow()).toBeUndefined();
    shell.activated();
    expect(calls).toEqual([]);
  });
});
