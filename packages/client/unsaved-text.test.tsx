// @vitest-environment jsdom
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type CloseDoc = (id: string, group: number) => void;
type Heard = (message: object, machine: string | null) => void;
const fake = vi.hoisted(() => ({
  desktop: false,
  heard: new Set<Heard>(),
  post: vi.fn(),
  attach: vi.fn(async (_id: string) => true),
  save: vi.fn(async (_path: string) => true),
  restore: vi.fn((_doc: object, _kept: object) => true),
  unsaved: [] as { path: string; baseline: string; text: string; conflict: boolean }[],
  dispose: vi.fn(),
  markConflict: vi.fn(),
  visibleDocs: [] as string[],
  phase: 'dirty' as 'clean' | 'dirty' | 'saving',
  saveListeners: new Set<() => void>(),
  shown: new Map<string, object>(),
  closeDoc: (() => {}) as CloseDoc,
  undoFailed: (_error: unknown) => {},
}));
vi.mock('./files/fs-undo', async (original) => {
  const real = await original<typeof import('./files/fs-undo')>();
  return {
    ...real,
    createUndoHistory(d: Parameters<typeof real.createUndoHistory>[0]) {
      fake.undoFailed = d.failed;
      return real.createUndoHistory(d);
    },
  };
});
vi.mock('./bridge', async (original) => ({
  ...(await original<typeof import('./bridge')>()),
  get isDesktop() {
    return fake.desktop;
  },
  post: fake.post,
  attachSession: fake.attach,
  subscribe(cb: Heard) {
    fake.heard.add(cb);
    return () => fake.heard.delete(cb);
  },
}));
vi.mock('./editor/editing-code', async () =>
  (await import('./editor/editing-code.fake')).fakeEditing({
    save: fake.save,
    restoreText: fake.restore,
    unsaved: () => fake.unsaved,
    dispose: fake.dispose,
    markConflict: fake.markConflict,
    phase: () => fake.phase,
    subscribe: (listener) => {
      fake.saveListeners.add(listener);
      return () => fake.saveListeners.delete(listener);
    },
  }),
);
// It needs the real Monaco, and shares its download with the list of agents.
vi.mock('./shell/center-pane', () => ({
  CenterPane({
    files,
    layout,
    onCloseDoc,
  }: {
    files: Map<string, object>;
    layout: { groups: { docs: { path: string }[] }[] };
    onCloseDoc: CloseDoc;
  }) {
    fake.visibleDocs = layout.groups.flatMap(({ docs }) => docs.map(({ path }) => path));
    fake.shown = files;
    fake.closeDoc = onCloseDoc;
    return null;
  },
}));

import { ChannelClosed } from '@conduit/protocol/network/channel';
import { FILE_GONE } from '@conduit/workspace/file-gone';
import { App } from './app';
// The bridge loads it on the first message, which may come after the test has ended.
import './host/fake-shell';
import { createFakeNetwork, demoDirectory, MACHINES } from './dashboard/network.fake';
import { clearDirty, updateDirty } from './editor/dirty-store';
import { keepText, keptFor } from './editor/kept-text';
import { notifySaved, registerSave } from './editor/save-registry';
import { asRead } from './host/file-reads';
import { machineStatus } from './host/machine-store';
import { SettingsProvider } from './settings/settings';

const ME = demoDirectory.me;
const AGENT = qualify(MACHINES.workstation, 'deploy');
const PATH = qualify(MACHINES.workstation, '/w/note.md');
const kept = { path: PATH, session: AGENT, baseline: 'old', text: 'mine', conflict: false };

let root: Root;
let network: ReturnType<typeof createFakeNetwork>;
const call = vi.fn();
function stubPage() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView ??= () => {};
}
beforeAll(stubPage);
beforeEach(() => {
  fake.desktop = false;
  fake.unsaved = [];
  fake.phase = 'dirty';
  call.mockResolvedValue({ ok: false, error: 'cloud_unreachable' });
  network = createFakeNetwork({ cloud: call });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  stubPage();
  clearDirty(PATH);
  keptFor('nobody');
  vi.clearAllMocks();
});

const say = (message: object, machine: string | null = MACHINES.workstation) =>
  act(async () => {
    for (const hear of fake.heard) hear(message, machine);
  });
const agentHere = () =>
  say({
    type: 'state',
    agents: [],
    projects: [],
    settings: {},
    sessions: [
      {
        id: AGENT,
        name: 'Deploy',
        agentId: 'bash',
        home: qualify(MACHINES.workstation, '/w'),
        roots: [],
        status: 'running',
        createdAt: 0,
        lastActiveAt: 0,
      },
    ],
  });
const fileHere = (content: string, error?: string, requestId?: number, hash?: string) =>
  say({
    type: 'fileContent',
    ...(requestId === undefined ? {} : { requestId }),
    doc: {
      path: PATH,
      content,
      language: 'markdown',
      truncated: false,
      binary: false,
      error,
      hash,
    },
  });
const start = () =>
  act(async () =>
    root.render(
      <SettingsProvider>
        <App network={network.store} />
      </SettingsProvider>,
    ),
  );
const button = (name: string, inside: ParentNode = document) =>
  [...inside.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent === name,
  );
const asked = () => {
  const event = new Event('beforeunload', { cancelable: true });
  dispatchEvent(event);
  return event.defaultPrevented;
};
const dialog = () => document.querySelector('[role="alertdialog"]');

/** The person has the file open again, with unsaved text in it. */
async function openWithText() {
  keepText(ME, [kept]);
  await start();
  await agentHere();
  await fileHere('old');
  await vi.waitFor(() => expect(fake.restore).toHaveBeenCalled());
  fake.unsaved = [{ path: PATH, baseline: 'old', text: 'mine', conflict: false }];
  updateDirty(PATH, 'old', 'mine');
}
async function pressSignOut() {
  await act(async () => document.querySelector<HTMLElement>('button.account')?.click());
  await vi.waitFor(() =>
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('Sign out'),
  );
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent === 'Sign out')
      ?.click(),
  );
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
}

it('says in plain words why an undo on another machine threw', async () => {
  await start();
  await act(async () => fake.undoFailed(new ChannelClosed('remote_off')));
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain('Remote access is off on that machine'),
  );
  expect(document.body.textContent).not.toContain('Channel closed');
});

it('leaving asks first while a file has unsaved text', async () => {
  await start();
  expect(asked()).toBe(false);
  updateDirty(PATH, 'old', 'mine');
  expect(asked()).toBe(true);
});

it('gives text back in its file, on the agent it was open for', async () => {
  keepText(ME, [kept]);
  await start();
  expect(fake.attach).toHaveBeenCalledWith(AGENT);
  await agentHere();
  expect(fake.post).toHaveBeenCalledWith({ type: 'readFile', path: PATH });
  await fileHere('newer');
  await vi.waitFor(() =>
    expect(fake.restore).toHaveBeenCalledWith(expect.objectContaining({ content: 'newer' }), kept),
  );
  expect(keptFor(ME)).toEqual([]);
});

it('a session that ends by itself keeps the text, and leaving the sign-in page asks', async () => {
  await openWithText();
  await act(async () => network.set(null, 'signed-out'));
  expect(document.querySelector('.workbench')).toBeNull();
  expect(asked()).toBe(true);
  expect(keptFor(ME)).toEqual([kept]);
});

it('signing out asks about unsaved text first, and Cancel stays signed in', async () => {
  await openWithText();
  await pressSignOut();
  expect(dialog()?.textContent).toContain('note.md');
  await act(async () => button('Cancel', dialog() ?? document)?.click());
  expect(dialog()).toBeNull();
  expect(call).not.toHaveBeenCalledWith('POST auth/sign-out', expect.anything());
  expect(asked()).toBe(true);
});

it('Save All saves before the question whether to sign out', async () => {
  await openWithText();
  await pressSignOut();
  await act(async () => button('Save', dialog() ?? document)?.click());
  expect(fake.save).toHaveBeenCalledWith(PATH, 'manual');
});

it('text the person doesn’t want is gone with the sign-out, unless they stay', async () => {
  await openWithText();
  await pressSignOut();
  await act(async () => button("Don't Save", dialog() ?? document)?.click());
  await vi.waitFor(() => expect(dialog()?.textContent).toContain('Sign out?'));
  await act(async () => button('Cancel', dialog() ?? document)?.click());
  expect(asked()).toBe(true);

  await pressSignOut();
  await act(async () => button("Don't Save", dialog() ?? document)?.click());
  await vi.waitFor(() => expect(dialog()?.textContent).toContain('Sign out?'));
  expect(asked()).toBe(false);
  await act(async () => network.set(null, 'signed-out'));
  expect(asked()).toBe(false);
  expect(keptFor(ME)).toEqual([]);
});

it('offers a copy when the agent has ended meanwhile, and keeps the text until it is taken', async () => {
  const write = vi.fn(async () => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write } });
  keepText(ME, [{ ...kept, session: qualify(MACHINES.workstation, 'ended') }]);
  await start();
  await vi.waitFor(() => expect(button('Copy')).toBeDefined());
  expect(document.body.textContent).toContain('Unsaved text of note.md');
  expect(keptFor(ME)).toHaveLength(1);
  await act(async () => button('Copy')?.click());
  expect(write).toHaveBeenCalledWith('mine');
  expect(keptFor(ME)).toEqual([]);
});

const agentLeftList = () =>
  say({ type: 'state', agents: [], projects: [], settings: {}, sessions: [] });

async function agentLeftDirectory() {
  await agentLeftList();
  await act(async () =>
    network.set(
      {
        ...demoDirectory,
        sessions: demoDirectory.sessions.filter(
          ({ machine, session }) => qualify(machine, session) !== AGENT,
        ),
      },
      'online',
    ),
  );
}

const changeDraft = async (baseline: string, text: string, phase: typeof fake.phase) => {
  await act(async () => {
    fake.phase = phase;
    fake.unsaved = [{ path: PATH, baseline, text, conflict: false }];
    updateDirty(PATH, baseline, text);
    for (const listener of fake.saveListeners) listener();
  });
};
const lastReconnectRead = () =>
  fake.post.mock.calls
    .map(([message]) => message)
    .filter((message) => message.type === 'readFile' && message.path === PATH)
    .findLast((message) => typeof message.requestId === 'number')?.requestId;

it('ignores a watcher read of a save that has not replied while the person keeps typing', async () => {
  await openWithText();
  await changeDraft('old', 'second edit', 'saving');
  await say({ type: 'fileChanged', path: PATH });
  await fileHere('first edit');
  expect(fake.markConflict).not.toHaveBeenCalled();
});

it('ignores a watcher read that predates a later completed save', async () => {
  await openWithText();
  await say({ type: 'fileChanged', path: PATH });
  await changeDraft('second saved edit', 'third edit', 'dirty');
  await fileHere('first edit');
  expect(fake.markConflict).not.toHaveBeenCalled();
});

it('rechecks a returning file after an overlapping auto-save before deciding it changed', async () => {
  await openWithText();
  await agentLeftList();
  await agentHere();
  const first = lastReconnectRead();
  await changeDraft('old', 'second edit', 'saving');
  await fileHere('first edit', undefined, first);
  expect(fake.markConflict).not.toHaveBeenCalled();
  expect(first).toEqual(expect.any(Number));
  expect(lastReconnectRead()).toBe(first);
  await changeDraft('first edit', 'second edit', 'dirty');
  await vi.waitFor(() => expect(lastReconnectRead()).not.toBe(first));
  await fileHere('first edit', undefined, lastReconnectRead());
  expect(fake.markConflict).not.toHaveBeenCalled();
  expect(asked()).toBe(true);
});

it('requests a fresh reconnect read if the baseline moved before the reply', async () => {
  await openWithText();
  await agentLeftList();
  await agentHere();
  const first = lastReconnectRead();
  expect(first).toEqual(expect.any(Number));
  await changeDraft('new baseline', 'further typing', 'dirty');
  await fileHere('earlier disk version', undefined, first);
  expect(fake.markConflict).not.toHaveBeenCalled();
  const second = lastReconnectRead();
  expect(second).not.toBe(first);
  await fileHere('new baseline', undefined, second);
  expect(fake.markConflict).not.toHaveBeenCalled();
});

it('keeps the tab and its text during a disconnect, then flags a newer file on return', async () => {
  await openWithText();
  await say({ type: 'activateSession', sessionId: AGENT });
  await vi.waitFor(() => expect(fake.visibleDocs).toContain(PATH), { timeout: 10_000 });
  await agentLeftList();
  expect(keptFor(ME)).toEqual([]);
  expect(fake.dispose).not.toHaveBeenCalledWith(PATH);
  expect(asked()).toBe(true);
  fake.post.mockClear();
  await agentHere();
  await say({ type: 'activateSession', sessionId: AGENT });
  await vi.waitFor(() => expect(fake.visibleDocs).toContain(PATH), { timeout: 10_000 });
  expect(fake.post).toHaveBeenCalledWith(expect.objectContaining({ type: 'readFile', path: PATH }));
  const requestId = lastReconnectRead();
  expect(requestId).toEqual(expect.any(Number));
  await fileHere('an unrelated reply');
  expect(fake.markConflict).not.toHaveBeenCalled();
  const newerVersion = 'b'.repeat(64);
  await fileHere('newer', undefined, requestId, newerVersion);
  expect(fake.markConflict).toHaveBeenCalledWith(PATH, 'changed', newerVersion);
  expect(fake.shown.get(PATH)).toMatchObject({ content: 'old' });
  expect(fake.dispose).not.toHaveBeenCalledWith(PATH);
  expect(fake.unsaved[0].text).toBe('mine');
  expect(asked()).toBe(true);
});

const DISK_VERSION = 'c'.repeat(64);
const putMachineOffline = () =>
  act(async () =>
    network.set(
      {
        ...demoDirectory,
        machines: demoDirectory.machines.map((machine) =>
          machine.id === MACHINES.workstation ? { ...machine, online: false } : machine,
        ),
      },
      'online',
    ),
  );
const bringMachineOnline = () => act(async () => network.set(demoDirectory, 'online'));

it.each([
  ['changed', 'changed while the machine was away', undefined, 'changed'],
  ['unchanged', 'old', undefined, null],
  ['equal to the draft but different from its baseline', 'mine', undefined, 'changed'],
  ['deleted', '', FILE_GONE, 'deleted'],
] as const)(
  'checks a %s file after the workbench refreshes its retained session snapshot',
  async (_kind, disk, error, conflict) => {
    await openWithText();
    await putMachineOffline();
    await bringMachineOnline();
    expect(lastReconnectRead()).toBeUndefined();
    await agentHere();
    const request = lastReconnectRead();
    expect(request).toEqual(expect.any(Number));
    await fileHere(disk, error, request, error ? undefined : DISK_VERSION);
    if (conflict === 'changed')
      expect(fake.markConflict).toHaveBeenCalledExactlyOnceWith(PATH, 'changed', DISK_VERSION);
    else if (conflict) expect(fake.markConflict).toHaveBeenCalledExactlyOnceWith(PATH, conflict);
    else expect(fake.markConflict).not.toHaveBeenCalled();
    expect(fake.shown.get(PATH)).toMatchObject({ content: 'old' });
    expect(fake.unsaved[0].text).toBe('mine');
    expect(asked()).toBe(true);
  },
);

it('waits for a fresh snapshot after a channel outage even if the directory stays online', async () => {
  await openWithText();
  await act(async () => {
    machineStatus(MACHINES.workstation, 'offline');
    machineStatus(MACHINES.workstation, 'offline');
  });
  expect(lastReconnectRead()).toBeUndefined();
  await agentHere();
  const request = lastReconnectRead();
  expect(request).toEqual(expect.any(Number));
  await fileHere('a newer file', undefined, request, DISK_VERSION);
  expect(fake.markConflict).toHaveBeenCalledExactlyOnceWith(PATH, 'changed', DISK_VERSION);
});

it('keeps all of the draft when access is removed during the outage', async () => {
  await openWithText();
  await putMachineOffline();
  await act(async () =>
    network.set(
      {
        ...demoDirectory,
        machines: demoDirectory.machines.filter(({ id }) => id !== MACHINES.workstation),
        sessions: demoDirectory.sessions.filter(({ machine }) => machine !== MACHINES.workstation),
      },
      'online',
    ),
  );
  expect(keptFor(ME)).toEqual([kept]);
  expect(lastReconnectRead()).toBeUndefined();
  expect(fake.markConflict).not.toHaveBeenCalled();
});

it('checks a retained draft exactly once per outage when the workbench comes back twice', async () => {
  await openWithText();
  const requests: number[] = [];
  for (const content of ['old', 'new after the second outage']) {
    await putMachineOffline();
    await bringMachineOnline();
    await agentHere();
    const request = lastReconnectRead();
    expect(request).toEqual(expect.any(Number));
    requests.push(request as number);
    await fileHere(content, undefined, request, DISK_VERSION);
    await agentHere();
  }
  const sent = fake.post.mock.calls
    .map(([message]) => message)
    .filter(
      (message) =>
        message.type === 'readFile' &&
        message.path === PATH &&
        typeof message.requestId === 'number',
    )
    .map((message) => message.requestId);
  expect(new Set(requests).size).toBe(2);
  expect(sent).toEqual(requests);
  expect(fake.markConflict).toHaveBeenCalledExactlyOnceWith(PATH, 'changed', DISK_VERSION);
});

it('keeps the text when the agent goes before the end of the session is known', async () => {
  await openWithText();
  await agentLeftDirectory();
  expect(keptFor(ME)).toEqual([kept]);
  await act(async () => network.set(null, 'signed-out'));
  expect(keptFor(ME)).toEqual([kept]);
});

it('keeps the still-open tab’s text when the person is signed out while the agent is away', async () => {
  await openWithText();
  await agentLeftList();
  expect(keptFor(ME)).toEqual([]);
  await act(async () => network.set(null, 'signed-out'));
  expect(keptFor(ME)).toEqual([kept]);
});

it('keeps the text when the share is revoked while the transport still lists the agent', async () => {
  await openWithText();
  await act(async () =>
    network.set(
      {
        ...demoDirectory,
        machines: demoDirectory.machines.map((machine) =>
          machine.id === MACHINES.workstation
            ? {
                id: machine.id,
                owner: machine.owner,
                name: machine.name,
                access: 'locked' as const,
              }
            : machine,
        ),
        sessions: demoDirectory.sessions.filter(
          ({ machine, session }) => qualify(machine, session) !== AGENT,
        ),
      },
      'online',
    ),
  );
  expect(keptFor(ME)).toEqual([kept]);
  await agentLeftList();
  expect(keptFor(ME)).toEqual([kept]);
});

it('Desktop gives the text back after a session that ended by itself, to the same person', async () => {
  fake.desktop = true;
  await openWithText();
  fake.restore.mockClear();
  await act(async () => network.set(null, 'signed-out'));
  await agentLeftList();
  expect(document.querySelector('.workbench')).not.toBeNull();
  expect(keptFor(ME)).toEqual([kept]);

  await act(async () => network.set(demoDirectory, 'online'));
  await agentHere();
  await fileHere('old');
  await vi.waitFor(() => expect(fake.restore).toHaveBeenCalledWith(expect.anything(), kept));
  expect(keptFor(ME)).toEqual([]);
});

it('Desktop never gives it to someone else', async () => {
  fake.desktop = true;
  await openWithText();
  fake.restore.mockClear();
  await act(async () => network.set(null, 'signed-out'));
  await agentLeftList();
  await act(async () => network.set({ ...demoDirectory, me: 'someone-else' }, 'online'));
  await agentHere();
  await fileHere('old');
  expect(fake.restore).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain('Unsaved text of');
  expect(keptFor(ME)).toEqual([]);
});

it('what was let go at one sign-out says nothing about text typed after the next sign-in', async () => {
  fake.desktop = true;
  await openWithText();
  await pressSignOut();
  await act(async () => button("Don't Save", dialog() ?? document)?.click());
  await vi.waitFor(() => expect(dialog()?.textContent).toContain('Sign out?'));
  await act(async () => network.set(null, 'signed-out'));
  await agentLeftList();
  expect(keptFor(ME)).toEqual([]);

  await act(async () => network.set(demoDirectory, 'online'));
  await act(async () => keepText(ME, [kept]));
  await agentHere();
  await fileHere('old');
  await vi.waitFor(() => expect(keptFor(ME)).toEqual([]));
  const later = { ...kept, text: 'typed after signing in again' };
  fake.unsaved = [later];
  updateDirty(PATH, later.baseline, later.text);
  await agentLeftDirectory();
  expect(keptFor(ME)).toEqual([later]);
});

it('a copy on offer goes with the person', async () => {
  fake.desktop = true;
  keepText(ME, [{ ...kept, session: qualify(MACHINES.workstation, 'ended') }]);
  await start();
  await vi.waitFor(() => expect(button('Copy')).toBeDefined());
  await act(async () => network.set(null, 'signed-out'));
  expect(button('Copy')).toBeUndefined();
});

async function showAgent() {
  await act(async () => button('More for Deploy pipeline')?.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent === 'Open')
      ?.click(),
  );
}

it('closing the agent without saving lets its text go', async () => {
  await openWithText();
  await showAgent();
  await vi.waitFor(() => expect(button('Close Deploy')).toBeDefined(), { timeout: 10_000 });
  await act(async () => button('Close Deploy')?.click());
  await vi.waitFor(() => expect(dialog()?.textContent).toContain('note.md'));
  await act(async () => button("Don't Save", dialog() ?? document)?.click());
  expect(fake.post).toHaveBeenCalledWith({
    type: 'kill',
    id: AGENT,
    requestId: expect.any(Number),
  });
  await agentLeftDirectory();
  expect(keptFor(ME)).toEqual([]);
});

it('a refused close says so, and the text is kept when the agent goes later', async () => {
  await openWithText();
  await showAgent();
  await vi.waitFor(() => expect(button('Close Deploy')).toBeDefined(), { timeout: 10_000 });
  await act(async () => button('Close Deploy')?.click());
  await vi.waitFor(() => expect(dialog()?.textContent).toContain('note.md'));
  await act(async () => button("Don't Save", dialog() ?? document)?.click());
  const kill = fake.post.mock.calls.map(([message]) => message).find(({ type }) => type === 'kill');
  await say({ type: 'session:opResult', requestId: kill?.requestId, ok: false });
  await vi.waitFor(() => expect(document.body.textContent).toContain('Couldn’t stop Deploy'));
  await agentLeftDirectory();
  expect(keptFor(ME)).toEqual([kept]);
});

const reads = () => fake.post.mock.calls.filter(([m]) => m.type === 'readFile').length;

it('keeps the text and backs off repeated reads until the machine can answer', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  keepText(ME, [kept]);
  await start();
  await agentHere();
  const before = reads();
  // From here the clock moves only when told. Left to follow real time it also counts what the
  // app's own drawing costs, which can carry it past the next read.
  vi.useRealTimers();
  vi.useFakeTimers();
  await fileHere('', 'The machine is offline');
  await act(async () => vi.advanceTimersByTimeAsync(4_000));
  expect(fake.restore).not.toHaveBeenCalled();
  expect(keptFor(ME)).toEqual([kept]);
  expect(button('Copy')).toBeDefined();
  expect(reads()).toBe(before);
  await act(async () => vi.advanceTimersByTimeAsync(1_500));
  expect(reads()).toBe(before + 1);

  await fileHere('', 'The machine is offline');
  await act(async () => vi.advanceTimersByTimeAsync(9_000));
  expect(reads()).toBe(before + 1);
  expect(keptFor(ME)).toEqual([kept]);
  await act(async () => vi.advanceTimersByTimeAsync(1_500));
  expect(reads()).toBe(before + 2);

  await fileHere('newer');
  await vi.waitFor(() =>
    expect(fake.restore).toHaveBeenCalledWith(expect.objectContaining({ content: 'newer' }), kept),
  );
  expect(keptFor(ME)).toEqual([]);
  expect(button('Copy')).toBeUndefined();
});

it('gives the text back in a file the machine says is gone', async () => {
  keepText(ME, [kept]);
  await start();
  await agentHere();
  await showAgent();
  await fileHere('', FILE_GONE);
  await vi.waitFor(() =>
    expect(fake.restore).toHaveBeenCalledWith(expect.objectContaining({ error: FILE_GONE }), kept),
  );
  // An error would take the place of the editor, and with it of the text.
  await vi.waitFor(() => expect(fake.shown.get(PATH)).toMatchObject({ content: '' }));
  expect(fake.shown.get(PATH)).not.toHaveProperty('error');
  expect(keptFor(ME)).toEqual([]);
});

it('the conflict a person hadn’t decided is kept with the text', async () => {
  await openWithText();
  fake.unsaved = [{ path: PATH, baseline: 'newer', text: 'mine', conflict: true }];
  await agentLeftDirectory();
  expect(keptFor(ME)).toEqual([{ ...kept, baseline: 'newer', conflict: true }]);
});

it('waits for a new answer when the agent is back, whatever was read before', async () => {
  fake.desktop = true;
  await openWithText();
  await agentLeftDirectory();
  fake.restore.mockClear();
  await act(async () => network.set(demoDirectory, 'online'));
  await agentHere();
  await act(async () => {});
  expect(fake.restore).not.toHaveBeenCalled();
  await fileHere('changed meanwhile');
  await vi.waitFor(() =>
    expect(fake.restore).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'changed meanwhile' }),
      kept,
    ),
  );
});

it('says nothing about an agent whose machine is only offline', async () => {
  const machines = demoDirectory.machines.map((machine) =>
    machine.id === MACHINES.workstation ? { ...machine, online: false } : machine,
  );
  const sessions = demoDirectory.sessions.filter(({ session }) => session !== 'deploy');
  network.set({ ...demoDirectory, machines, sessions }, 'online');
  keepText(ME, [kept]);
  await start();
  expect(button('Copy')).toBeUndefined();
  expect(keptFor(ME)).toEqual([kept]);
  await act(async () => network.set({ ...demoDirectory, sessions }, 'online'));
  expect(button('Copy')).toBeDefined();
});

it('a file that takes no text any more, or a copy that fails, costs nothing', async () => {
  const write = vi.fn(async () => {});
  write.mockRejectedValueOnce(new Error('denied'));
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write } });
  fake.restore.mockReturnValueOnce(false);
  keepText(ME, [kept]);
  await start();
  await agentHere();
  await fileHere('old');
  await vi.waitFor(() => expect(button('Copy')).toBeDefined());
  expect(keptFor(ME)).toEqual([kept]);
  await act(async () => button('Copy')?.click());
  expect(keptFor(ME)).toEqual([kept]);
  await act(async () => button('Copy')?.click());
  expect(write).toHaveBeenLastCalledWith('mine');
  expect(keptFor(ME)).toEqual([]);
});

it('at the end of a browser’s session the text is kept for its own agent, and its buffer let go', async () => {
  await openWithText();
  await say({
    type: 'state',
    agents: [],
    projects: [],
    settings: {},
    sessions: ['other', 'deploy'].map((id) => ({
      id: qualify(MACHINES.workstation, id),
      name: id,
      agentId: 'bash',
      home: qualify(MACHINES.workstation, '/w'),
      roots: [],
      status: 'running',
      createdAt: 0,
      lastActiveAt: 0,
    })),
  });
  fake.dispose.mockClear();
  await act(async () => network.set(null, 'signed-out'));
  expect(keptFor(ME)).toEqual([kept]);
  expect(fake.dispose).toHaveBeenCalledWith(PATH);
});

it('names a file the browser has no room for beside the sign-in, and lets it be copied', async () => {
  const write = vi.fn(async () => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write } });
  await openWithText();
  const text = 'x'.repeat(6_000_000);
  fake.unsaved = [{ path: PATH, baseline: 'old', text, conflict: false }];
  await act(async () => network.set(null, 'signed-out'));
  expect(document.body.textContent).toContain('Signing in loses the unsaved text of note.md');
  await act(async () => button('Copy')?.click());
  expect(write).toHaveBeenCalledWith(text);
  expect(asked()).toBe(false);
});

it('Desktop’s question at the sign-out names only files of other machines', async () => {
  fake.desktop = true;
  updateDirty('/here/local.md', 'old', 'mine');
  await openWithText();
  await pressSignOut();
  expect(dialog()?.textContent).toContain('note.md');
  expect(dialog()?.textContent).not.toContain('local.md');
  clearDirty('/here/local.md');
});

it('asks for one agent at a time, since the next one asked for gives up the one before', async () => {
  let arrive = (_here: boolean) => {};
  fake.attach.mockImplementationOnce(() => new Promise((done) => (arrive = done)));
  const second = demoDirectory.sessions.find(
    ({ machine, session }) => machine === MACHINES.workstation && session !== 'deploy',
  );
  if (!second) throw new Error('one agent only');
  const session = qualify(MACHINES.workstation, second.session);
  keepText(ME, [kept, { ...kept, path: `${PATH}2`, session }]);
  await start();
  expect(fake.attach.mock.calls).toEqual([[AGENT]]);
  await act(async () => arrive(false));
  expect(fake.attach.mock.calls).toEqual([[AGENT], [session]]);
  await act(async () => {});
  expect(fake.attach).toHaveBeenCalledTimes(2);
});

it('offers a copy when the person closed the file before it could be read', async () => {
  keepText(ME, [kept]);
  await start();
  await agentHere();
  await showAgent();
  await vi.waitFor(() => expect(fake.visibleDocs).toEqual([PATH]));
  await fileHere('', 'The machine is offline');
  await act(async () => fake.closeDoc(`file:${PATH}`, 1));
  await fileHere('old');
  await act(async () => {});
  expect(fake.restore).not.toHaveBeenCalled();
  expect(button('Copy')).toBeDefined();
  expect(keptFor(ME)).toEqual([kept]);
});

it.each([
  [false, true],
  [true, false],
])(
  'a half-typed message keeps the page open only in a browser (Desktop: %s)',
  async (desktop, asks) => {
    fake.desktop = desktop;
    await start();
    const message = document.body.appendChild(document.createElement('textarea'));
    message.value = 'half a message';
    message.dispatchEvent(new Event('input', { bubbles: true }));
    // On Desktop a page that asks can't be closed, and it never loads itself anew.
    expect(asked()).toBe(asks);
    message.value = '';
    expect(asked()).toBe(false);
  },
);

it('offers a copy when the person closed the file and no answer comes', async () => {
  keepText(ME, [kept]);
  await start();
  await agentHere();
  await showAgent();
  await vi.waitFor(() => expect(fake.visibleDocs).toEqual([PATH]));
  expect(button('Copy')).toBeUndefined();
  await act(async () => fake.closeDoc(`file:${PATH}`, 1));
  await vi.waitFor(() => expect(button('Copy')).toBeDefined());
  expect(document.body.textContent).toContain('Unsaved text of note.md');
  expect(keptFor(ME)).toEqual([kept]);
});

it('keeps the saved text when an answer from before the save arrives late, and reads the file once more', async () => {
  keepText(ME, [kept]);
  await start();
  await agentHere();
  await showAgent();
  await vi.waitFor(() => expect(fake.visibleDocs).toEqual([PATH]), { timeout: 10_000 });
  await fileHere('old');
  expect(fake.shown.get(PATH)).toMatchObject({ content: 'old' });
  const { asked } = asRead({ type: 'readFile', path: PATH }) as { asked?: number };
  await act(async () => notifySaved(PATH, 'saved', 'h2'));
  fake.post.mockClear();
  const late = {
    path: PATH,
    content: 'old',
    language: 'markdown',
    truncated: false,
    binary: false,
  };
  await say({ type: 'fileContent', asked, doc: late });
  expect(fake.shown.get(PATH)).toMatchObject({ content: 'saved' });
  // Marked as not asked for by the person, who is then not told when it fails.
  expect(fake.post.mock.calls).toContainEqual([{ type: 'readFile', path: PATH, auto: true }]);
});

it('asks again when something was typed while closing with Save was saving', async () => {
  await openWithText();
  await showAgent();
  await vi.waitFor(() => expect(fake.visibleDocs).toEqual([PATH]), { timeout: 10_000 });
  const saved = Promise.withResolvers<boolean>();
  const stop = registerSave(PATH, { save: () => saved.promise });
  try {
    await act(async () => {
      // It ends with the answer to the dialog.
      void fake.closeDoc(`file:${PATH}`, 1);
    });
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    await act(async () => button('Save', dialog() ?? document)?.click());
    expect(dialog()).toBeNull();
    // The text that was typed meanwhile keeps it unsaved.
    await act(async () => saved.resolve(true));
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('note.md'));
    expect(fake.visibleDocs).toEqual([PATH]);
  } finally {
    stop();
  }
});

it('keeps the browser open during composition in a document editor', async () => {
  await start();
  const editor = document.body.appendChild(document.createElement('div'));
  editor.setAttribute('contenteditable', 'true');
  editor.textContent = 'Saved text';
  editor.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '書' }));
  expect(asked()).toBe(true);
  editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '書' }));
  expect(asked()).toBe(false);
});

describe('Stop on the Dashboard, for an agent with unsaved text', () => {
  const stop = async () => {
    await act(async () => button('More for Deploy pipeline')?.click());
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent === 'Stop')
        ?.click(),
    );
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('note.md'));
  };
  const answer = (name: string) => act(async () => button(name, dialog() ?? document)?.click());
  const kill = { type: 'kill', id: AGENT, requestId: expect.any(Number) };
  const reply = async (ok: boolean) => {
    const sent = fake.post.mock.calls.map(([message]) => message).find((m) => m.type === 'kill');
    await say({ type: 'session:opResult', requestId: sent.requestId, ok });
  };

  it('asks about the text first, and Cancel stops nothing', async () => {
    await openWithText();
    await stop();
    await answer('Cancel');
    expect(dialog()).toBeNull();
    expect(fake.post).not.toHaveBeenCalledWith(kill);
    await agentLeftDirectory();
    expect(keptFor(ME)).toEqual([kept]);
  });

  it('Save All saves, then stops', async () => {
    await openWithText();
    await stop();
    fake.save.mockImplementationOnce(async () => {
      expect(fake.post).not.toHaveBeenCalledWith(kill);
      fake.phase = 'clean';
      return true;
    });
    await answer('Save');
    expect(fake.save).toHaveBeenCalledWith(PATH, 'manual');
    await vi.waitFor(() => expect(fake.post).toHaveBeenCalledWith(kill));
  });

  it('stops nothing when a file could not be saved', async () => {
    await openWithText();
    await stop();
    fake.save.mockResolvedValueOnce(false);
    await answer('Save');
    expect(dialog()?.textContent).toContain('note.md');
    expect(fake.post).not.toHaveBeenCalledWith(kill);
  });

  it("Don't Save lets the text go", async () => {
    await openWithText();
    await stop();
    await answer("Don't Save");
    expect(fake.post).toHaveBeenCalledWith(kill);
    await reply(true);
    await agentLeftDirectory();
    expect(keptFor(ME)).toEqual([]);
  });

  it('keeps the text after all when the machine did not stop the agent and it goes later', async () => {
    await openWithText();
    await stop();
    await answer("Don't Save");
    await reply(false);
    expect(document.body.textContent).toContain('Couldn’t stop Deploy pipeline');
    await agentLeftDirectory();
    expect(keptFor(ME)).toEqual([kept]);
  });
});
