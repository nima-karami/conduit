// @vitest-environment jsdom
import { act, type RefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavEntry } from '../editor/editor-nav';
import { type AppNavigation, type EditorHistory, useAppNavigation } from './navigation';
import type { NetworkStore } from './seams';
import { createSignedOutNetwork } from './signed-out-network';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

type Status = ReturnType<NetworkStore['status']>;
type LastView = 'dashboard' | 'editor';

function network(first: Status, lastView: LastView | null = null) {
  const listeners = new Set<() => void>();
  let status = first;
  let preferences = lastView && { lastView, showHiddenFolders: false, spaces: {} };
  const setPreferences = vi.fn();
  const store: NetworkStore = {
    ...createSignedOutNetwork(),
    status: () => status,
    preferences: () => preferences,
    setPreferences,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    store,
    setPreferences,
    async become(next: Status, view?: LastView) {
      status = next;
      if (view) preferences = { lastView: view, showHiddenFolders: false, spaces: {} };
      await act(async () => {
        for (const listener of listeners) listener();
      });
    },
  };
}

let root: Root;
let nav: AppNavigation;
let session: string | null;
let doc: NavEntry | null;
let editor: { [K in keyof EditorHistory]: EditorHistory[K] };
let render: () => Promise<void>;

const file = (path: string, sessionId = 's1'): NavEntry => ({
  sessionId,
  doc: { kind: 'file', path },
});

beforeEach(() => {
  session = 's1';
  doc = null;
  editor = {
    currentDoc: () => doc,
    isLive: () => true,
    isOnScreen: (entry) => entry.doc.path === doc?.doc.path,
    apply: async (entry) => {
      doc = entry;
      return 'applied';
    },
    hasSession: (id) => id === 's1' || id === 's2',
    attachSession: vi.fn(async () => false),
    openSettings: vi.fn(),
    openSession: vi.fn((id: string) => {
      session = id;
    }),
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
});

async function start(
  store: NetworkStore,
  meanwhile?: 'dashboard',
  compact = false,
  browser = false,
) {
  const deps: RefObject<EditorHistory> = { current: editor };
  function Probe() {
    nav = useAppNavigation(store, session, deps, meanwhile, compact, browser);
    return null;
  }
  root = createRoot(document.createElement('div'));
  render = () => act(async () => root.render(<Probe />));
  await render();
}
const go = (place: Parameters<AppNavigation['navigation']['go']>[0]) =>
  act(async () => nav.navigation.go(place));
const back = async () => {
  await act(async () => nav.navigation.back());
  await render();
};

const shop = { view: 'dashboard', section: 'agents', space: 'shop' } as const;
const machines = { view: 'dashboard', section: 'machines' } as const;

it('Settings open for the machine that was asked for', async () => {
  await start(network('online').store);
  await go({ view: 'settings', section: 'agents', machine: 'm1' });
  expect(editor.openSettings).toHaveBeenLastCalledWith('agents', 'm1');
  await go({ view: 'settings', section: 'account' });
  expect(editor.openSettings).toHaveBeenLastCalledWith('account', undefined);
});

describe('which view shows', () => {
  it('signed out, there is only Editor', async () => {
    await start(network('signed-out').store);
    expect(nav.signedIn).toBe(false);
    await go(machines);
    expect(nav.view).toBe('editor');
    expect(nav.canBack).toBe(false);
  });

  it('opens Dashboard after sign-in, whatever was done before it', async () => {
    const net = network('signed-out');
    await start(net.store);
    await go({ view: 'editor', session: 's2' });
    await net.become('loading');
    expect(nav.view).toBe('editor');
    await net.become('online', 'editor');
    expect(nav.view).toBe('dashboard');
    expect(net.setPreferences).toHaveBeenLastCalledWith({ lastView: 'dashboard' });
  });

  it('opens the last view when it starts signed in', async () => {
    await start(network('online', 'dashboard').store);
    expect(nav.view).toBe('dashboard');
  });

  it('keeps the view the person chose while preferences were loading', async () => {
    const net = network('loading');
    await start(net.store);
    await go({ view: 'editor', session: 's1' });
    await net.become('online', 'dashboard');
    expect(nav.view).toBe('editor');
  });

  it('a browser shows Dashboard until it knows, as Editor has nothing without a connection', async () => {
    const net = network('loading');
    await start(net.store, 'dashboard');
    expect(nav.view).toBe('dashboard');
    await net.become('offline');
    expect(nav.view).toBe('dashboard');
    await net.become('online', 'editor');
    expect(nav.view).toBe('editor');
  });

  it('keeps Dashboard when the person chose it while it only stood in for the last view', async () => {
    const net = network('loading');
    await start(net.store, 'dashboard');
    await act(async () => nav.show('dashboard'));
    expect(net.setPreferences).toHaveBeenLastCalledWith({ lastView: 'dashboard' });
    await net.become('online', 'editor');
    expect(nav.view).toBe('dashboard');
  });

  it('a browser that signs out does not keep Dashboard', async () => {
    const net = network('online', 'dashboard');
    await start(net.store, 'dashboard');
    await net.become('signed-out');
    expect(nav.view).toBe('editor');
  });

  it('does not follow a view chosen on another device', async () => {
    const net = network('online', 'editor');
    await start(net.store);
    await net.become('online', 'dashboard');
    expect(nav.view).toBe('editor');
  });

  it('remembers the view for next time', async () => {
    const net = network('online', 'editor');
    await start(net.store);
    await act(async () => nav.show('dashboard'));
    expect(net.setPreferences).toHaveBeenLastCalledWith({ lastView: 'dashboard' });
  });

  it('signing out leaves Dashboard and forgets where it was', async () => {
    const net = network('online', 'dashboard');
    await start(net.store);
    await go(shop);
    await net.become('signed-out');
    expect(nav.view).toBe('editor');
    await net.become('online');
    expect(nav.navigation.place).toEqual({ view: 'dashboard', section: 'agents' });
  });
});

describe('signing out', () => {
  it('forgets the places of the person who left', async () => {
    const net = network('online', 'dashboard');
    await start(net.store);
    await go(shop);
    await go(machines);
    await net.become('signed-out');
    await net.become('online');
    expect(nav.canBack).toBe(false);
    await back();
    expect(nav.navigation.place).toEqual({ view: 'dashboard', section: 'agents' });
  });

  it('keeps the way back to local files', async () => {
    const net = network('online', 'editor');
    await start(net.store);
    doc = file('a.ts');
    await act(async () => nav.recordJump(file('a.ts'), file('b.ts')));
    doc = file('b.ts');
    await render();
    await net.become('signed-out');
    expect(nav.canBack).toBe(true);
  });
});

describe('back from signing in again', () => {
  const left = (place: unknown) =>
    sessionStorage.setItem('conduit.return-place', JSON.stringify(place));
  afterEach(() => sessionStorage.clear());

  it('opens where the person was, as a start and not a step', async () => {
    const space = { ...shop, space: '00000000-0000-4000-8000-000000000030' };
    left(space);
    const net = network('signed-out');
    await start(net.store);
    expect(nav.view).toBe('editor');
    await net.become('loading');
    await net.become('online', 'editor');
    expect(nav.navigation.place).toEqual(space);
    expect(nav.canBack).toBe(false);
  });

  it('opens it on a page that starts signed in, once', async () => {
    left({ view: 'dashboard', section: 'machines' });
    const net = network('online', 'editor');
    await start(net.store);
    expect(nav.navigation.place).toEqual(machines);
    await go(shop);
    await net.become('offline');
    expect(nav.navigation.place).toEqual(shop);
  });

  it('attaches the agent that was open', async () => {
    left({ view: 'editor', session: 'mac/s9' });
    editor.attachSession = vi.fn(async () => true);
    await start(network('online', 'dashboard').store);
    expect(nav.view).toBe('editor');
    expect(editor.openSession).toHaveBeenCalledExactlyOnceWith('mac/s9');
  });
});

describe('one history for both views', () => {
  it('goes back through sections and into Editor as it was left', async () => {
    await start(network('online', 'editor').store);
    await go(shop);
    await go(machines);
    await back();
    expect(nav.navigation.place).toEqual(shop);
    await back();
    expect(nav.navigation.place).toEqual({ view: 'editor', session: 's1' });
    expect(nav.canBack).toBe(false);
    expect(nav.canForward).toBe(true);
  });

  it('returns to the file that was open, not to the terminal', async () => {
    await start(network('online', 'editor').store);
    doc = file('/a.ts');
    await go(shop);
    doc = null;
    await back();
    expect(nav.view).toBe('editor');
    expect(doc).toEqual(file('/a.ts'));
  });

  it('goes back to Dashboard from an agent opened there', async () => {
    await start(network('online', 'dashboard').store);
    await go(shop);
    await go({ view: 'editor', session: 's2' });
    await render();
    expect(editor.openSession).toHaveBeenCalledWith('s2');
    expect(nav.navigation.place).toEqual({ view: 'editor', session: 's2' });
    await back();
    expect(nav.navigation.place).toEqual(shop);
  });

  it('the switch keeps the place of each view', async () => {
    await start(network('online', 'dashboard').store);
    await go(shop);
    await act(async () => nav.show('editor'));
    expect(nav.navigation.place).toEqual({ view: 'editor', session: 's1' });
    expect(editor.openSession).not.toHaveBeenCalled();
    await act(async () => nav.show('dashboard'));
    expect(nav.navigation.place).toEqual(shop);
  });

  it('skips an agent that has ended and places that need an account', async () => {
    const net = network('online', 'dashboard');
    await start(net.store);
    await go({ view: 'editor', session: 's2' });
    await go(shop);
    editor.hasSession = (id) => id === 's1';
    session = 's1';
    await back();
    expect(nav.navigation.place).toEqual({ view: 'dashboard', section: 'agents' });
    await net.become('signed-out');
    expect(nav.canBack).toBe(false);
    expect(nav.canForward).toBe(false);
  });

  it('going where you already are is not a step', async () => {
    await start(network('online', 'editor').store);
    await go(shop);
    await go({ ...shop });
    await back();
    expect(nav.view).toBe('editor');
  });
});

describe('an agent this window has not opened yet', () => {
  it('is attached first, then opened as one step', async () => {
    await start(network('online', 'dashboard').store);
    await go(shop);
    let settle = (_ok: boolean) => {};
    editor.attachSession = vi.fn(
      () =>
        new Promise<boolean>((done) => {
          settle = done;
        }),
    );
    await go({ view: 'editor', session: 'mac/s9' });
    expect(editor.attachSession).toHaveBeenCalledWith('mac/s9');
    expect(nav.view).toBe('dashboard');
    expect(editor.openSession).not.toHaveBeenCalled();
    await act(async () => settle(true));
    await render();
    expect(editor.openSession).toHaveBeenCalledExactlyOnceWith('mac/s9');
    expect(nav.view).toBe('editor');
    await back();
    expect(nav.navigation.place).toEqual(shop);
  });

  it('is not a step until it is there, and one that is there opens without waiting', async () => {
    await start(network('online', 'dashboard').store);
    await go({ view: 'editor', session: 's2' });
    expect(editor.attachSession).not.toHaveBeenCalled();
    expect(editor.openSession).toHaveBeenCalledExactlyOnceWith('s2');
    await back();
    await go({ view: 'editor', session: 'mac/s9' });
    expect(editor.openSession).not.toHaveBeenCalledWith('mac/s9');
    expect(nav.view).toBe('dashboard');
  });

  it('is skipped by Back once its agent is gone', async () => {
    await start(network('online', 'editor').store);
    await go(machines);
    await go({ view: 'editor', session: 's2' });
    await go(shop);
    editor.hasSession = () => false;
    await back();
    expect(nav.navigation.place).toEqual(machines);
    expect(editor.openSession).toHaveBeenCalledExactlyOnceWith('s2');
  });

  it('leaves everything where it is when it cannot be attached', async () => {
    await start(network('online', 'dashboard').store);
    await go(shop);
    await go({ view: 'editor', session: 'mac/s9' });
    expect(editor.attachSession).toHaveBeenCalledWith('mac/s9');
    expect(editor.openSession).not.toHaveBeenCalled();
    expect(nav.navigation.place).toEqual(shop);
  });

  it('does not pull the person back when they went elsewhere meanwhile', async () => {
    await start(network('online', 'dashboard').store);
    let settle = (_ok: boolean) => {};
    editor.attachSession = () =>
      new Promise<boolean>((done) => {
        settle = done;
      });
    await go({ view: 'editor', session: 'mac/s9' });
    await go(machines);
    await act(async () => settle(true));
    expect(editor.openSession).not.toHaveBeenCalled();
    expect(nav.navigation.place).toEqual(machines);
  });
});

describe('a person who types while an agent is still on its way', () => {
  let settle = (_ok: boolean) => {};
  let field: HTMLTextAreaElement;
  beforeEach(() => {
    field = document.body.appendChild(document.createElement('textarea'));
  });
  afterEach(() => field.remove());
  const type = (init: KeyboardEventInit, on: HTMLElement = field) =>
    act(async () => {
      on.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
    });
  async function onItsWay() {
    await start(network('online', 'editor').store);
    editor.attachSession = () =>
      new Promise<boolean>((done) => {
        settle = done;
      });
    await go({ view: 'editor', session: 'mac/s9' });
  }
  it.each(['a text field', 'a terminal'])('stays in %s', async (what) => {
    if (what === 'a terminal') field.className = 'xterm-helper-textarea';
    await onItsWay();
    await type({ key: 'a' });
    await act(async () => settle(true));
    expect(editor.openSession).not.toHaveBeenCalled();
  });
  it.each<[string, KeyboardEventInit, boolean]>([
    ['a modifier alone', { key: 'Shift' }, true],
    ['the shortcut that opened it, still held', { key: 'k', ctrlKey: true, repeat: true }, true],
    ['a key outside any text', { key: 'a' }, false],
  ])('is taken there after %s', async (_, key, inField) => {
    await onItsWay();
    await type(key, inField ? field : document.body);
    await act(async () => settle(true));
    expect(editor.openSession).toHaveBeenCalledExactlyOnceWith('mac/s9');
  });
  it('does not hold up the next one', async () => {
    await onItsWay();
    await type({ key: 'a' });
    await go({ view: 'editor', session: 'mac/s9' });
    await act(async () => settle(true));
    expect(editor.openSession).toHaveBeenCalledExactlyOnceWith('mac/s9');
  });
});

describe('what a person opens from Dashboard', () => {
  it('an agent brings Editor forward and Back returns to Dashboard', async () => {
    await start(network('online', 'dashboard').store);
    await go(shop);
    await act(async () => {
      nav.showSession('s2');
      session = 's2';
    });
    await render();
    expect(nav.navigation.place).toEqual({ view: 'editor', session: 's2' });
    await back();
    expect(nav.navigation.place).toEqual(shop);
  });

  it('a file is one step, not one for Editor and one for the file', async () => {
    await start(network('online', 'dashboard').store);
    await go(shop);
    await act(async () => {
      nav.recordNav(file('/a.ts'));
      doc = file('/a.ts');
    });
    await render();
    expect(nav.view).toBe('editor');
    await back();
    expect(nav.navigation.place).toEqual(shop);
  });

  it('changing agent inside Editor is not a step', async () => {
    await start(network('online', 'editor').store);
    await act(async () => nav.showSession('s2'));
    expect(nav.canBack).toBe(false);
  });
});

it('replaces the phone tab and goes back to the agents list without reopening the terminal', async () => {
  await start(network('online', 'editor').store, undefined, true);
  const list = { view: 'dashboard', section: 'agents' };
  expect(nav.navigation.place).toEqual(list);
  const terminal = { view: 'editor', session: 's1', phone: 'terminal' };
  const files = { view: 'editor', session: 's1', phone: 'files' } as const;

  await act(async () => nav.showSession('s1'));
  expect(nav.navigation.place).toEqual(terminal);
  await go(files);
  expect(nav.navigation.place).toEqual(files);
  await back();
  expect(nav.navigation.place).toEqual(list);
  expect(editor.openSession).not.toHaveBeenCalled();
});

it('a phone has no Editor without an agent: the agent list is Dashboard', async () => {
  await start(network('online', 'editor').store, undefined, true);
  // The last view was Editor and nothing is picked: a reload, or a wide window made narrow.
  expect(nav.view).toBe('dashboard');
  expect(nav.navigation.place).toEqual({ view: 'dashboard', section: 'agents' });
  await act(async () => nav.showSession('s1'));
  expect(nav.view).toBe('editor');
  await go({ view: 'editor', session: null, phone: 'agents' });
  expect(nav.view).toBe('dashboard');
});

it('restores focus to the agent opener when phone Back lands on Dashboard', async () => {
  await start(network('online', 'dashboard').store, undefined, true);
  const row = document.createElement('button');
  const terminal = document.createElement('button');
  document.body.append(row, terminal);
  try {
    row.focus();
    await go({ view: 'editor', session: 's1' });
    terminal.focus();
    await back();
    expect(nav.view).toBe('dashboard');
    expect(document.activeElement).toBe(row);
  } finally {
    row.remove();
    terminal.remove();
  }
});

it('records a phone agent pick only once when opening it also selects it', async () => {
  await start(network('online', 'dashboard').store, undefined, true);
  editor.openSession = (id) => {
    nav.showSession(id);
    session = id;
  };
  await go({ view: 'editor', session: 's2' });
  expect(nav.navigation.place).toEqual({ view: 'editor', session: 's2', phone: 'terminal' });
  await back();
  expect(nav.view).toBe('dashboard');
  expect(nav.canBack).toBe(false);
});

it('a two-entry browser jump cancels an agent that is still attaching', async () => {
  await start(network('online', 'dashboard').store, undefined, true, true);
  await go({ view: 'editor', session: 's1' });
  await vi.waitFor(async () => {
    await render();
    expect(nav.view).toBe('editor');
  });
  // Entering Editor connects the browser trail. From its start, two places make two entries.
  await act(async () => nav.navigation.back());
  await vi.waitFor(async () => {
    await render();
    expect(nav.view).toBe('dashboard');
  });
  await go(machines);
  await go({ view: 'dashboard', section: 'people' });
  const marker = window.history.state.conduitEditor;
  expect(marker.position).toBe(2);

  let finishAttach: (attached: boolean) => void = () => {};
  editor.attachSession = () =>
    new Promise((resolve) => {
      finishAttach = resolve;
    });
  await go({ view: 'editor', session: 'still-attaching' });

  await act(async () => {
    window.dispatchEvent(
      new PopStateEvent('popstate', {
        state: { conduitEditor: { ...marker, position: 0 } },
      }),
    );
  });
  await render();
  await act(async () => finishAttach(true));
  await render();
  expect(nav.view).toBe('dashboard');
  expect(editor.openSession).toHaveBeenCalledTimes(1);
});

it('opens a phone document one level above the Files tab', async () => {
  await start(network('online', 'dashboard').store, undefined, true);
  await go({ view: 'editor', session: 's1' });
  const files = { view: 'editor', session: 's1', phone: 'files' } as const;
  await go(files);
  const entry = file('/note.md');
  await act(async () => {
    nav.recordNav(entry);
    doc = entry;
  });
  expect(nav.navigation.place).toEqual({ view: 'editor', session: 's1', phone: 'document' });
  await act(async () => {
    const later = { ...entry, pos: { line: 50, column: 1 } };
    nav.recordJump(entry, later);
    doc = later;
  });
  await back();
  expect(nav.navigation.place).toEqual(files);
  await back();
  expect(nav.view).toBe('dashboard');
});

it('restores the phone stop after reload and accepts a single Back to its origin', async () => {
  const store = network('online', 'editor').store;
  store.directory = () => ({
    me: 'person',
    revision: 0,
    networks: [],
    machines: [],
    sessions: [],
    connections: [],
    spaces: [],
    people: [],
  });
  const files = { view: 'editor', session: 's2', phone: 'files' } as const;
  const mark = { account: 'person', token: 'loaded', position: 1, stop: { place: files } };
  window.history.replaceState({ conduitEditor: mark }, '');
  try {
    await start(store, undefined, true, true);
    await vi.waitFor(async () => {
      await render();
      expect(nav.navigation.place).toEqual(files);
    });
    expect(nav.canBack).toBe(true);
    await act(async () => {
      window.dispatchEvent(
        new PopStateEvent('popstate', {
          state: { conduitEditor: { ...mark, position: 0, stop: { place: shop } } },
        }),
      );
    });
    expect(nav.navigation.place).toEqual(shop);
  } finally {
    window.history.replaceState(null, '');
  }
});
