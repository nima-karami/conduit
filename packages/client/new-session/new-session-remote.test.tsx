// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { type Channel, ChannelClosed, createChannels } from '@conduit/protocol/network/channel';
import type { Directory, MachineEntry } from '@conduit/protocol/network/directory';
import type { MachineFacts } from '@conduit/protocol/network/machine-facts';
import type { ConfigOp, ConfigReply } from '@conduit/workspace/contracts/machine-config';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  listeners: new Set<(m: HostToWebview) => void>(),
  machines: new Map<string | null, unknown>(),
  desktop: true,
  config: vi.fn<(machine: string | null, op: ConfigOp) => Promise<ConfigReply>>(),
  asks: (_machine: string) => {},
}));
vi.mock('../bridge', () => ({
  isHosted: true,
  get isDesktop() {
    return h.desktop;
  },
  callsOn: (machine: string | null) => ({ config: (op: ConfigOp) => h.config(machine, op) }),
  post: (m: WebviewToHost) => h.posted.push(m),
  personAsks: (machine: string) => h.asks(machine),
  subscribe: (cb: (m: HostToWebview) => void) => {
    h.listeners.add(cb);
    return () => h.listeners.delete(cb);
  },
}));
vi.mock('../host/folders', () => ({
  foldersOn: (machine: string | null) => h.machines.get(machine),
}));

import { createFakeMachine, type FakeMachine } from '../folder-browser/folder-calls.fake';
import { createTransport } from '../host/transport';
import {
  type Navigation,
  NavigationContext,
  type NetworkStore,
  NetworkStoreContext,
} from '../shell/seams';
import { NewSessionModal, type NewSessionModalProps } from './new-session-modal';
import { BRIEF_STR } from './role-brief-strings';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = uuid(1);
const WORKSTATION = uuid(10);
const LAPTOP = uuid(11);
const WORK = '/home/alex/work';

const machine = (
  id: string,
  name: string,
  over: Partial<Extract<MachineEntry, { online: boolean }>> = {},
): MachineEntry => ({
  id,
  owner: ME,
  name,
  system: 'linux-x64' as never,
  form: 'lite',
  version: '1.0.0',
  online: true,
  lastSeen: 0,
  remoteAccess: true,
  access: 'owner',
  agents: [
    { cli: 'claude', state: 'ready', firstMessage: true, version: null },
    { cli: 'codex', state: 'ready', firstMessage: true, version: null },
  ],
  ...over,
});
const directoryOf = (machines: MachineEntry[]): Directory => ({
  revision: 1,
  me: ME,
  networks: [],
  machines,
  sessions: [],
  connections: [],
  spaces: [],
  people: [],
});
const GB = 1024 ** 3;
const numbers = (id: string, processor: number): MachineFacts => ({
  id,
  added: null,
  icon: null,
  capacity: { processors: 8, memory: 32 * GB, arch: 'x64' },
  load: {
    processor,
    processorRecent: processor,
    memoryUsed: 8 * GB,
    memoryTotal: 32 * GB,
    starting: 0,
  },
});
function createStore(
  first: Directory | null,
  thisMachine: string | null = null,
  facts: MachineFacts[] = [],
) {
  const measured = { facts };
  let directory = first;
  let preferences = { lastView: 'editor' as const, showHiddenFolders: false, spaces: {} };
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const store: NetworkStore = {
    directory: () => directory,
    status: () => 'online',
    preferences: () => preferences,
    setPreferences(change) {
      preferences = { ...preferences, ...change } as typeof preferences;
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    thisMachine,
    retry() {},
    origin: null,
    cloud: {
      // Only the machines' icons and numbers.
      call: async (route, ..._request) => {
        if (route !== 'GET machines') throw new Error('The dialog must not call the Cloud');
        return { ok: true, value: { machines: measured.facts } } as never;
      },
      library: async () => {
        throw new Error('The dialog must not call the Cloud');
      },
    },
  };
  return {
    store,
    measured,
    set(next: Directory) {
      directory = next;
      changed();
    },
  };
}

let host: HTMLDivElement;
let root: Root;
let workstation: FakeMachine;
let laptop: FakeMachine;
const onClose = vi.fn();
const onStarted = vi.fn();
const go = vi.fn();
const navigation: Navigation = {
  place: { view: 'editor', session: null },
  go,
  back() {},
  forward() {},
};

const ctx: NewSessionModalProps['ctx'] = {
  active: undefined,
  sessions: [],
  projects: [{ id: 'p1', name: 'shop', order: 0, space: uuid(20) }],
  repos: [{ path: '/local/app', name: 'app', lastOpened: 1 }],
  agents: [
    {
      id: 'cli:claude',
      label: 'claude',
      command: 'claude',
      args: [],
      icon: 'terminal',
      color: 'green',
      cwdStrategy: 'workspaceFolder',
    },
  ],
  launchers: [{ id: 'cli:claude', kind: 'cli', uses: 0 }],
  defaultAgentId: '',
};

const settle = () => act(async () => vi.advanceTimersByTimeAsync(0));
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
async function show(store: NetworkStore | null, over: Partial<NewSessionModalProps> = {}) {
  await act(async () =>
    root.render(
      <NavigationContext value={navigation}>
        <NetworkStoreContext value={store}>
          <NewSessionModal
            prefill={{}}
            ctx={ctx}
            onClose={onClose}
            onStarted={onStarted}
            {...over}
          />
        </NetworkStoreContext>
      </NavigationContext>,
    ),
  );
  await settle();
}
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find(
    (one) => (one.getAttribute('aria-label') ?? one.textContent) === name,
  );
  if (!found) throw new Error(`no button ${name}`);
  return found;
};
const items = () => [...document.querySelectorAll<HTMLButtonElement>('.ctxmenu__item')];
async function click(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    target.click();
  });
  await settle();
}
async function pick(field: string, option: string) {
  await click(button(field));
  const item = items().find((one) => one.textContent?.startsWith(option));
  if (!item) throw new Error(`no option ${option}`);
  await click(item);
}
async function typeIn(label: string, value: string) {
  const area = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
  if (!area) throw new Error(`no field ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(area, value);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function openFolder(name: string) {
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (one) => one.dataset.name === name,
  );
  if (!row) throw new Error(`no folder ${name}`);
  await click(row);
}
const folders = () =>
  [...document.querySelectorAll<HTMLElement>('.ns-folder')].map((one) => one.dataset.folder);
const opened = () =>
  h.posted.filter((m): m is Extract<WebviewToHost, { type: 'openRepo' }> => m.type === 'openRepo');
async function answer(reply: Partial<Extract<HostToWebview, { type: 'openRepo:result' }>>) {
  await act(async () => {
    for (const listener of [...h.listeners])
      listener({
        type: 'openRepo:result',
        requestId: opened().at(-1)?.requestId ?? -1,
        droppedRoots: [],
        ...reply,
      });
  });
  await settle();
}

beforeEach(() => {
  h.config.mockResolvedValue({ ok: false, error: 'peer_unreachable', message: '' });
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  workstation = createFakeMachine();
  laptop = createFakeMachine({ last: '/home/alex' });
  h.machines.set(WORKSTATION, workstation.calls);
  h.machines.set(LAPTOP, laptop.calls);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  h.posted.length = 0;
  h.desktop = true;
  h.listeners.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const two = () =>
  createStore(directoryOf([machine(WORKSTATION, 'Workstation'), machine(LAPTOP, 'Laptop')]));

describe('the machine', () => {
  it('opened for a machine, picks an agent that is ready there once it is known', async () => {
    const network = createStore(null);
    await show(network.store, { prefill: { machineId: WORKSTATION } });
    await act(async () => network.set(directoryOf([machine(WORKSTATION, 'Workstation')])));
    await click(button('Browse'));
    await openFolder('shop');
    await click(button('Choose'));
    expect(button('Start').disabled).toBe(false);
    await click(button('Start'));
    expect(opened()[0]).toMatchObject({ agentId: 'claude' });
  });

  // Board order, then what the board doesn't draw.
  it('asks agent, machine, folder and first message before the space', async () => {
    const network = createStore(directoryOf([machine(WORKSTATION, 'Workstation')]));
    await show(network.store, { prefill: { machineId: WORKSTATION } });
    const labels = [...document.querySelectorAll('.ns__body .ns__label')];
    expect(labels.map((label) => label.textContent)).toEqual([
      'Agent',
      'Machine',
      'Folder',
      'First message',
      'Space',
    ]);
  });

  it('is not asked for when signed out or when there is no other one', async () => {
    await show(null);
    expect(() => button('Machine')).toThrow();
    await show(createStore(directoryOf([])).store);
    expect(() => button('Machine')).toThrow();
  });

  it('lists the ones this person may start agents on, and says why one can’t be used', async () => {
    const { store } = createStore(
      directoryOf([
        machine(WORKSTATION, 'Workstation'),
        machine(LAPTOP, 'Laptop', { online: false }),
        machine(uuid(12), 'Mac', { remoteAccess: false }),
        machine(uuid(13), 'Sam’s laptop', { access: 'control-start' }),
        machine(uuid(14), 'View only', { access: 'control' }),
        { id: uuid(15), owner: uuid(2), name: 'Locked', access: 'locked' },
      ]),
    );
    await show(store);
    await click(button('Machine'));
    expect(items().map((one) => one.textContent)).toEqual([
      'Freest machineSam’s laptop',
      'Sam’s laptop',
      'This computer',
      'Workstation',
      'MacRemote access is off',
      'LaptopOffline',
    ]);
    expect(items().map((one) => one.disabled)).toEqual([false, false, false, false, true, true]);
  });

  it('lists this computer once, as itself', async () => {
    const { store } = createStore(
      directoryOf([machine(LAPTOP, 'Laptop'), machine(WORKSTATION, 'Workstation')]),
      LAPTOP,
    );
    await show(store);
    await click(button('Machine'));
    expect(items().map((one) => one.textContent)).toEqual([
      'Freest machineThis computer',
      'This computer',
      'Workstation',
    ]);
  });

  it('changing machine resets the folder to the last one used there', async () => {
    await show(two().store);
    expect(folders()).toEqual(['/local/app']);
    await pick('Machine', 'Workstation');
    expect(folders()).toEqual([WORK]);
    await pick('Machine', 'Laptop');
    expect(folders()).toEqual(['/home/alex']);
  });

  it('that drops offline while the dialog is open blocks Start with the reason', async () => {
    const network = two();
    await show(network.store);
    await pick('Machine', 'Workstation');
    await pick('Agent', 'Codex');
    expect(button('Start').disabled).toBe(false);
    network.set(directoryOf([machine(WORKSTATION, 'Workstation', { online: false })]));
    await settle();
    expect(button('Start').disabled).toBe(true);
    expect(document.querySelector('.ns__reason')?.textContent).toBe('Workstation is offline');
  });

  it('without the agent program says so and opens the machine’s page', async () => {
    const { store } = createStore(
      directoryOf([
        machine(WORKSTATION, 'Workstation', {
          agents: [
            { cli: 'claude', state: 'not_installed', firstMessage: true, version: null },
            { cli: 'codex', state: 'not_signed_in', firstMessage: true, version: null },
          ],
        }),
      ]),
    );
    await show(store, { prefill: { machineId: WORKSTATION } });
    expect(document.body.textContent).toContain('Claude Code isn’t installed on Workstation');
    expect(button('Start').disabled).toBe(true);
    await click(button('Install'));
    expect(go).toHaveBeenCalledWith({
      view: 'dashboard',
      section: 'machines',
      machine: WORKSTATION,
    });
    await pick('Agent', 'Codex');
    expect(document.body.textContent).toContain('Codex isn’t signed in on Workstation');
    expect(button('Sign in')).toBeDefined();
  });
});

describe('browsing', () => {
  it('replaces the dialog’s content, and Back restores every field', async () => {
    const shop = { id: uuid(20), network: uuid(30), name: 'shop', owner: ME, people: [] };
    const machines = [machine(WORKSTATION, 'Workstation'), machine(LAPTOP, 'Laptop')];
    await show(createStore({ ...directoryOf(machines), spaces: [shop] }).store);
    await pick('Machine', 'Workstation');
    await pick('Agent', 'Codex');
    await pick('Space: No space', 'shop');
    await typeIn('First message', 'Write tests');
    await click(button('Browse'));
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Choose a folder');
    expect(() => button('Start')).toThrow();
    await click(button('Back'));
    expect(button('Machine').textContent).toBe('Workstation');
    expect(button('Agent').textContent).toBe('Codex');
    expect(button('Space: shop')).toBeDefined();
    expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Write tests');
    expect(folders()).toEqual([WORK]);
    expect(document.activeElement).toBe(button('Browse'));
  });

  it('Escape goes back; it does not close the dialog', async () => {
    await show(two().store);
    await pick('Machine', 'Workstation');
    await click(button('Browse'));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(button('Start')).toBeDefined();
  });

  it('the chosen folder replaces the only one; Add folder keeps it', async () => {
    await show(two().store);
    await pick('Machine', 'Workstation');
    await click(button('Browse'));
    await openFolder('shop');
    await click(button('Choose'));
    expect(folders()).toEqual([`${WORK}/shop`]);
    await click(button('Add folder'));
    await openFolder('api');
    await click(button('Choose'));
    expect(folders()).toEqual([`${WORK}/shop`, `${WORK}/api`]);
  });

  it('hidden folders are remembered for the person', async () => {
    const { store } = two();
    await show(store);
    await pick('Machine', 'Workstation');
    await click(button('Browse'));
    await click(button('Show hidden folders'));
    expect(store.preferences()?.showHiddenFolders).toBe(true);
    expect(button('Show hidden folders').getAttribute('aria-pressed')).toBe('true');
  });

  it('on this computer in Desktop the system dialog stays', async () => {
    await show(two().store);
    await click(button('Browse'));
    await click(items().find((one) => one.textContent === 'Browse…') as HTMLElement);
    expect(h.posted.some((m) => m.type === 'folder:pick')).toBe(true);
    expect(document.body.textContent).not.toContain('Choose a folder');
  });
});

describe('starting on another machine', () => {
  const ready = async () => {
    await show(two().store);
    await pick('Machine', 'Workstation');
    await pick('Agent', 'Codex');
  };

  it('posts the ordinary openRepo with that machine’s paths', async () => {
    await ready();
    await click(button('Add folder'));
    await click(button('This machine'));
    await openFolder('srv');
    await click(button('Choose'));
    await typeIn('First message', '  Write tests  ');
    await click(button('Start'));
    expect(opened()).toHaveLength(1);
    expect(opened()[0]).toMatchObject({
      path: qualify(WORKSTATION, WORK),
      roots: [qualify(WORKSTATION, '/srv')],
      agentId: 'codex',
      projectId: null,
      firstMessage: 'Write tests',
    });
    await answer({ sessionId: qualify(WORKSTATION, 's1') });
    expect(onStarted).toHaveBeenCalledWith(qualify(WORKSTATION, 's1'), []);
  });

  it('leaves the brief to the agent there, unless this person chose one', async () => {
    await ready();
    expect(button('Role brief')).toBeDefined();
    await click(button('Start'));
    expect(opened()[0].brief).toEqual({ kind: 'agent' });
    await answer({ error: 'invalid-path' });
    await click(button('Role brief'));
    await click(button('None'));
    await click(button('Role brief, changed'));
    await click(button('Start'));
    expect(opened()[1].brief).toEqual({ kind: 'none' });
  });

  it('a folder that is gone is said beside the folder, with every value kept', async () => {
    await ready();
    await typeIn('First message', 'Write tests');
    await click(button('Start'));
    await answer({ error: 'home-missing' });
    expect(document.querySelector('.ns-folders-frame [role="alert"]')?.textContent).toBe(
      'work is gone',
    );
    expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Write tests');
    expect(button('Start').disabled).toBe(false);
  });

  it('an agent that can’t be given a task has no First message, and none is sent', async () => {
    const agents = [
      { cli: 'claude', state: 'ready' as const, firstMessage: true, version: null },
      { cli: 'codex', state: 'ready' as const, firstMessage: false, version: null },
    ];
    const { store } = createStore(directoryOf([machine(WORKSTATION, 'Workstation', { agents })]));
    await show(store);
    await pick('Machine', 'Workstation');
    await typeIn('First message', 'Write tests');
    await pick('Agent', 'Codex');
    expect(document.querySelector('textarea')).toBeNull();
    await click(button('Start'));
    expect(opened()[0]).not.toHaveProperty('firstMessage');
    await answer({ error: 'invalid-path' });
    await pick('Agent', 'Claude Code');
    expect(document.querySelector('textarea')?.value).toBe('Write tests');
  });

  it('an agent that opened without its message says so and keeps the text to copy', async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', { clipboard: { writeText: async (t: string) => copied.push(t) } });
    await ready();
    await typeIn('First message', 'Write tests');
    await click(button('Start'));
    await answer({ sessionId: qualify(WORKSTATION, 's1'), messageError: 'store unavailable' });
    expect(onStarted).not.toHaveBeenCalled();
    expect(document.querySelector('.ns__error')?.textContent).toBe(
      'Codex started, but didn’t get your first message',
    );
    expect(document.querySelector('textarea')?.value).toBe('Write tests');
    expect(() => button('Start')).toThrow();
    await click(button('Copy'));
    expect(copied).toEqual(['Write tests']);
    expect(onStarted).not.toHaveBeenCalled();
    await click(button('Open session'));
    expect(onStarted).toHaveBeenCalledExactlyOnceWith(qualify(WORKSTATION, 's1'), []);
    expect(opened()).toHaveLength(1);
  });

  const said = () => document.querySelector('.ns__error')?.textContent;
  const MAYBE = 'Codex may have started on Workstation';
  const ids = () => opened().map((one) => one.launchId);

  it('asks again with the same id until the machine can say whether it started', async () => {
    await ready();
    await click(button('Start'));
    expect(ids()[0]).toMatch(/^[0-9a-f-]{36}$/u);
    await answer({ checking: true });
    expect(said()).toBe(MAYBE);
    expect(opened()).toHaveLength(1);
    await pass(3000);
    expect(opened()).toHaveLength(2);
    await answer({ sessionId: qualify(WORKSTATION, 's1') });
    expect(new Set(ids()).size).toBe(1);
    expect(onStarted).toHaveBeenCalledExactlyOnceWith(qualify(WORKSTATION, 's1'), []);
  });

  it('no answer at all is asked again the same way, after 30 s', async () => {
    await ready();
    await click(button('Start'));
    await pass(29_000);
    expect(said()).toBeUndefined();
    await pass(2000);
    expect(said()).toBe(MAYBE);
    await pass(3000);
    expect(opened()).toHaveLength(2);
    expect(new Set(ids()).size).toBe(1);
  });

  it('gives up after two minutes; Start then asks with the same id, unless the form changed', async () => {
    await ready();
    await click(button('Start'));
    await pass(180_000);
    expect(button('Start').disabled).toBe(false);
    expect(said()).toBe(MAYBE);
    const asked = opened().length;
    await pass(60_000);
    expect(opened()).toHaveLength(asked);
    await click(button('Start'));
    expect(new Set(ids()).size).toBe(1);
    await pass(180_000);
    await typeIn('First message', 'Another');
    expect(said()).toBe(MAYBE);
    await click(button('Start'));
    expect(new Set(ids()).size).toBe(2);
  });

  it('losing the machine meanwhile proves nothing, so it asks on', async () => {
    await ready();
    await click(button('Start'));
    await answer({ checking: true });
    await pass(3000);
    await answer({ error: 'server-unavailable' });
    expect(said()).toBe(MAYBE);
    await pass(3000);
    expect(opened()).toHaveLength(3);
    expect(new Set(ids()).size).toBe(1);
  });

  it.each([
    ['the machine lost at once', { error: 'server-unavailable' as const }],
    ['an answer that says nothing', {}],
  ])('%s proves nothing either: it may have started, and the id stays', async (_what, first) => {
    await ready();
    await click(button('Start'));
    await answer(first);
    expect(said()).toBe(MAYBE);
    await pass(3000);
    expect(opened()).toHaveLength(2);
    expect(new Set(ids()).size).toBe(1);
  });

  it('a refusal ends it, and the next press is a new start', async () => {
    await ready();
    await click(button('Start'));
    await answer({ checking: true });
    await pass(3000);
    await answer({ error: 'invalid-path' });
    expect(said()).toBeUndefined();
    expect(document.querySelector('.ns__folder-error, [role="alert"]')).not.toBeNull();
    await click(button('Start'));
    expect(new Set(ids()).size).toBe(2);
  });

  it('can be left while it asks, and then asks no more', async () => {
    await ready();
    await click(button('Start'));
    expect(button('Cancel').disabled).toBe(true);
    await answer({ checking: true });
    await click(button('Cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => root.render(null));
    await pass(10_000);
    expect(opened()).toHaveLength(1);
  });

  it('allowing what a space opens up goes on with the same start', async () => {
    await ready();
    await click(button('Start'));
    await answer({ refusal: { reason: 'needs_confirmation', gains: [], rules: [] } });
    await click(button('Start session'));
    expect(opened()).toHaveLength(2);
    expect(new Set(ids()).size).toBe(1);
  });
});

it('a local start carries the first message, and leaves it out when empty', async () => {
  await show(null);
  await act(async () => {
    for (const listener of [...h.listeners]) {
      for (const m of h.posted) {
        if (m.type === 'folder:probe')
          listener({
            type: 'folder:probeResult',
            requestId: m.requestId,
            results: m.paths.map((path) => ({ path, exists: true })),
          });
        if (m.type === 'launch:preview')
          listener({
            type: 'launch:previewResult',
            requestId: m.requestId,
            cwd: m.home,
            display: 'claude',
            skippedAddDirRoots: [],
          });
        if (m.type === 'brief:agentPreview')
          listener({
            type: 'brief:agentPreviewed',
            requestId: m.requestId,
            supported: false,
            has: false,
          });
      }
    }
  });
  await click(button('Start'));
  expect(opened()[0]).not.toHaveProperty('firstMessage');
  await answer({ error: 'invalid-path' });
  await typeIn('First message', 'Hello');
  await click(button('Start'));
  expect(opened()[1]).toMatchObject({ path: '/local/app', firstMessage: 'Hello' });
});

describe('what a machine calls its own commands', () => {
  const agents = ['cli:claude', 'shell:zsh', 'c-81f2'].map((cli) => ({
    cli,
    state: 'ready' as const,
    firstMessage: false,
    version: null,
  }));
  const offered = async () => {
    await click(button('Agent'));
    return items().map((one) => one.textContent);
  };

  it('is asked of the person’s own machine', async () => {
    h.config.mockResolvedValue({
      ok: true,
      result: {
        op: 'launchers',
        rev: '1',
        launchers: [],
        agents: [
          { id: 'shell:zsh', label: 'zsh' },
          { id: 'c-81f2', label: 'Nightly review' },
        ],
      },
    });
    await show(createStore(directoryOf([machine(WORKSTATION, 'Workstation', { agents })])).store);
    await pick('Machine', 'Workstation');
    expect(h.config).toHaveBeenCalledExactlyOnceWith(WORKSTATION, { op: 'launchers.get' });
    expect(await offered()).toEqual(['Claude Code', 'zsh', 'Nightly review', 'Custom command…']);
  });

  it.each([true, false])(
    'adds a custom command only to the chosen owned machine (Desktop %s)',
    async (desktop) => {
      h.desktop = desktop;
      const own = machine(WORKSTATION, 'Workstation', { agents });
      const guest = machine(LAPTOP, 'Laptop', { agents, owner: uuid(2), access: 'control-start' });
      h.config.mockResolvedValue({
        ok: true,
        result: { op: 'launchers', rev: '1', launchers: [], agents: [] },
      });
      await show(createStore(directoryOf([own, guest])).store);
      await pick('Machine', 'Laptop');
      expect(await offered()).not.toContain('Custom command…');
      await act(async () =>
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
      );
      await pick('Machine', 'Workstation');
      await pick('Agent', 'Custom command…');
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Command"]');
      if (!input) throw new Error('Missing custom command field');
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          'node --version',
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      h.config.mockResolvedValueOnce({ ok: false, error: 'refused', message: 'Try again' });
      await click(button('Add'));
      expect(input.value).toBe('node --version');
      expect(document.querySelector('.ns-custom [role="alert"]')?.textContent).toBe('Try again');
      h.config.mockResolvedValueOnce({
        ok: true,
        result: {
          op: 'launchers',
          rev: '2',
          launchers: [{ id: 'custom:node', kind: 'custom', uses: 0 }],
          agents: [{ id: 'custom:node', label: 'Node command' }],
        },
      });
      await click(button('Add'));
      expect(h.config).toHaveBeenLastCalledWith(WORKSTATION, {
        op: 'launchers.add',
        commandLine: 'node --version',
        label: null,
      });
      expect(h.config).not.toHaveBeenCalledWith(
        LAPTOP,
        expect.objectContaining({ op: 'launchers.add' }),
      );
      expect(button('Agent').textContent).toBe('Node command');
      expect(button('Start').disabled).toBe(false);
      await click(button('Start'));
      expect(opened()[0]).toMatchObject({
        agentId: 'custom:node',
        path: qualify(WORKSTATION, WORK),
      });
    },
  );

  it('is not asked of someone else’s, and a shell is still named', async () => {
    const theirs = machine(LAPTOP, 'Laptop', { agents, owner: uuid(2), access: 'control-start' });
    await show(createStore(directoryOf([theirs])).store);
    await pick('Machine', 'Laptop');
    expect(h.config).not.toHaveBeenCalled();
    expect(await offered()).toEqual(['Claude Code', 'zsh', 'c-81f2']);
  });

  it('does not lose the agent picked when the machine changes', async () => {
    const both = ['cli:claude', 'cli:codex'].map((cli) => ({ ...agents[0], cli }));
    await show(
      createStore(
        directoryOf([
          machine(WORKSTATION, 'Workstation', { agents: both }),
          machine(LAPTOP, 'Laptop', { agents: both }),
        ]),
      ).store,
    );
    await pick('Machine', 'Workstation');
    await pick('Agent', 'Codex');
    await pick('Machine', 'Laptop');
    await click(button('Start'));
    expect(opened()[0].agentId).toBe('cli:codex');
  });

  describe('with two machines', () => {
    const answers = new Map<string | null, (reply: ConfigReply) => void>();
    const says = (id: string, label: string) =>
      act(async () =>
        answers.get(id)?.({
          ok: true,
          result: { op: 'launchers', rev: '1', launchers: [], agents: [{ id: 'c-81f2', label }] },
        }),
      );
    beforeEach(async () => {
      answers.clear();
      h.config.mockImplementation((id) => new Promise((resolve) => answers.set(id, resolve)));
      const both = [
        machine(WORKSTATION, 'Workstation', { agents }),
        machine(LAPTOP, 'Laptop', { agents }),
      ];
      await show(createStore(directoryOf(both)).store);
      await pick('Machine', 'Workstation');
    });

    it('never shows one machine’s name for the other’s command', async () => {
      await says(WORKSTATION, 'Nightly review');
      await pick('Machine', 'Laptop');
      expect(await offered()).toEqual(['Claude Code', 'zsh', 'c-81f2', 'Custom command…']);
    });

    it('keeps the names of the machine picked when the other answers late', async () => {
      await pick('Machine', 'Laptop');
      await says(LAPTOP, 'Release notes');
      await says(WORKSTATION, 'Nightly review');
      expect(await offered()).toEqual(['Claude Code', 'zsh', 'Release notes', 'Custom command…']);
    });
  });
});

describe('a role brief from a file, in a browser', () => {
  const input = () => document.querySelector<HTMLInputElement>('input[type="file"]');
  async function chooseFile(content: BlobPart, bytes?: () => Promise<ArrayBuffer>) {
    const field = input();
    if (!field) throw new Error('no file field');
    const file = new File([content], 'reviewer.md');
    const read = vi.fn(
      bytes ??
        (async () =>
          typeof content === 'string' ? new TextEncoder().encode(content).buffer : content),
    );
    Object.defineProperty(file, 'arrayBuffer', { value: read });
    Object.defineProperty(field, 'files', { value: [file], configurable: true });
    await act(async () => field.dispatchEvent(new Event('change', { bubbles: true })));
    await settle();
    return read;
  }
  async function toFile() {
    h.desktop = false;
    await show(two().store);
    await pass(2000);
    await click(button('Role brief'));
    await click(button('File'));
  }

  it('reads the file here and sends its text', async () => {
    await toFile();
    expect(document.querySelector('input[aria-label="Role brief file"]')).toBeNull();
    await chooseFile('Review every import.');
    const area = document.querySelector<HTMLTextAreaElement>('.ns-brief__text');
    expect(area?.value).toBe('Review every import.');
    await click(button('Start'));
    expect(opened()[0].brief).toEqual({ kind: 'text', text: 'Review every import.' });
    expect(h.posted.map((m) => m.type)).not.toContain('file:pick');
    expect(h.posted.map((m) => m.type)).not.toContain('brief:probe');
  });

  it.each([
    ['too long', 'x'.repeat(65_537), 'brief-too-large'],
    ['not text', new Uint8Array([0xff, 0xfe, 0x00]).buffer, 'brief-invalid'],
  ] as const)('says so when it is %s, and keeps Start shut', async (_what, content, error) => {
    await toFile();
    await chooseFile(content);
    expect(document.querySelector('.ns-brief__error')?.textContent).toBe(BRIEF_STR.errors[error]);
    expect(document.querySelector('.ns-brief__text')).toBeNull();
    await click(button('Start'));
    expect(opened()).toEqual([]);
  });

  it('never reads a file that is far too big', async () => {
    await toFile();
    expect(await chooseFile('x'.repeat(65_537))).not.toHaveBeenCalled();
  });

  it('keeps the file chosen last, whichever is read first', async () => {
    await toFile();
    let finish = (_: ArrayBuffer) => {};
    await chooseFile('first', () => new Promise((resolve) => (finish = resolve)));
    await chooseFile(new Uint8Array([0xff]).buffer);
    await act(async () => finish(new TextEncoder().encode('first').buffer as ArrayBuffer));
    await settle();
    expect(document.querySelector('.ns-brief__text')).toBeNull();
  });

  it('takes the same file again once it was put right', async () => {
    await toFile();
    const cleared = vi.fn();
    Object.defineProperty(input(), 'value', { set: cleared, configurable: true });
    await chooseFile(new Uint8Array([0xff]).buffer);
    expect(cleared).toHaveBeenCalledWith('');
  });

  it('says so when it is empty', async () => {
    await toFile();
    await chooseFile('  ');
    await click(button('Start'));
    expect(opened()).toEqual([]);
  });
});

describe('the space, signed in', () => {
  const SHOP = uuid(20);
  const INFRA = uuid(21);
  const SAM = uuid(2);
  const NETWORK = uuid(30);
  const space = (id: string, name: string, owner = ME, people: string[] = []) => ({
    id,
    network: NETWORK,
    name,
    owner,
    people,
  });
  const signedInDirectory = (): Directory => ({
    ...directoryOf([
      machine(WORKSTATION, 'Workstation'),
      machine(LAPTOP, 'Sam’s laptop', { owner: SAM, access: 'control-start' }),
    ]),
    networks: [{ id: NETWORK, name: 'Alex', owner: ME }],
    spaces: [space(SHOP, 'shop', ME, [SAM]), space(INFRA, 'infra')],
    people: [
      { id: ME, name: 'Alex', roles: [], lastSeen: 0 },
      { id: SAM, name: 'Sam', roles: [], lastSeen: 0 },
    ],
  });
  const signedIn = (call?: NetworkStore['cloud']['call']) => {
    const { store } = createStore(signedInDirectory());
    if (!call) return store;
    return Object.defineProperty(store, 'cloud', { value: { call } });
  };
  /** This computer's agents wait for their brief's preview, which these tests don't answer. */
  const showOn = async (store: NetworkStore, over?: Partial<NewSessionModalProps>) => {
    await show(store, over);
    await pick('Machine', 'Workstation');
  };
  const spaceNames = async () => {
    const field = document.querySelector<HTMLElement>('.ns-space');
    await click(field as HTMLElement);
    const names = items().map((one) => one.textContent);
    await click(field as HTMLElement);
    return names;
  };
  const pickSpace = async (name: string) => {
    await click(document.querySelector<HTMLElement>('.ns-space') as HTMLElement);
    await click(items().find((one) => one.textContent === name) as HTMLElement);
  };
  const createSpace = async (name: string) => {
    await pickSpace('+ New space…');
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Space name"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, name);
      field?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      field?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
  };

  it('is one of the Cloud’s, and is sent as such', async () => {
    await showOn(signedIn());
    expect(await spaceNames()).toEqual(['No space', 'shop', 'infra', '+ New space…']);
    await pickSpace('infra');
    await click(button('Start'));
    expect(opened()[0].space).toBe(INFRA);
    expect(opened()[0]).not.toHaveProperty('projectId');
  });

  it('No space sends neither', async () => {
    await showOn(signedIn());
    await click(button('Start'));
    expect(opened()[0]).not.toHaveProperty('space');
    expect(opened()[0].projectId).toBeNull();
  });

  it('starts at the one asked for', async () => {
    await showOn(signedIn(), { prefill: { space: INFRA } });
    await click(button('Start'));
    expect(opened()[0].space).toBe(INFRA);
  });

  it('starts at the Cloud’s copy of this computer’s space', async () => {
    await showOn(signedIn(), { prefill: { projectId: 'p1' } });
    await click(button('Start'));
    expect(opened()[0].space).toBe(SHOP);
  });

  it('offers only spaces the machine’s owner is in', async () => {
    await showOn(signedIn(), { prefill: { space: INFRA } });
    await pick('Machine', 'Sam’s laptop');
    expect(await spaceNames()).toEqual(['No space', 'shop', '+ New space…']);
  });

  const field = () => document.querySelector('.ns-space')?.textContent;
  const flagged = () => document.querySelector('.ns-space__error')?.textContent;

  it('one that can’t be used on the chosen machine stays, marked, until another is chosen', async () => {
    await showOn(signedIn(), { prefill: { space: INFRA } });
    await pick('Machine', 'Sam’s laptop');
    expect([field(), flagged()]).toEqual(['infra', 'Not available here']);
    expect(button('Start').disabled).toBe(true);
    await pick('Machine', 'Workstation');
    expect([field(), flagged()]).toEqual(['infra', undefined]);
    expect(button('Start').disabled).toBe(false);
  });

  it('one deleted meanwhile stays, marked, and Start waits for a choice', async () => {
    const network = createStore(signedInDirectory());
    await showOn(network.store, { prefill: { space: INFRA } });
    network.set({ ...signedInDirectory(), spaces: [space(SHOP, 'shop')] });
    await settle();
    expect([field(), flagged()]).toEqual(['infra', 'Not available here']);
    expect(button('Start').disabled).toBe(true);
    await pickSpace('No space');
    expect(flagged()).toBeUndefined();
    await click(button('Start'));
    expect(opened()[0].projectId).toBeNull();
  });

  it('the directory arriving after the dialog opened turns this computer’s space into the Cloud’s', async () => {
    const network = createStore(null);
    await show(network.store, { prefill: { projectId: 'p1' } });
    await pass(5000);
    expect(field()).toBe('shop');
    network.set({ ...signedInDirectory(), machines: [] });
    await settle();
    expect([field(), flagged()]).toEqual(['shop', undefined]);
    await click(button('Start'));
    expect(opened()[0].space).toBe(SHOP);
  });

  /** Without the id of the question itself, which differs each time. */
  const requests = () => opened().map(({ requestId: _question, ...request }) => request);

  it('this computer’s space is found in the Cloud under another name', async () => {
    const spaces = [space(INFRA, 'shop'), space(SHOP, 'store')];
    const { store } = createStore({ ...signedInDirectory(), spaces });
    await show(store, { prefill: { projectId: 'p1' } });
    await pass(5000);
    await click(button('Start'));
    expect(opened()[0].space).toBe(SHOP);
  });

  it('a space this computer hasn’t taken to the Cloud isn’t mistaken for one with its name', async () => {
    await show(signedIn(), {
      ctx: { ...ctx, projects: [{ id: 'p1', name: 'shop', order: 0 }] },
      prefill: { projectId: 'p1' },
    });
    await pass(5000);
    await click(button('Start'));
    expect(button('Space: No space')).toBeDefined();
    expect(opened()[0]).toMatchObject({ projectId: null });
    expect(opened()[0].space).toBeUndefined();
  });

  it('a start nobody confirmed is repeated exactly as first sent, also once the directory is here', async () => {
    const network = createStore(null);
    await show(network.store, { prefill: { projectId: 'p1' } });
    await pass(5000);
    await click(button('Start'));
    await pass(180_000);
    network.set({ ...signedInDirectory(), machines: [] });
    await settle();
    await click(button('Start'));
    expect(requests().length).toBeGreaterThan(2);
    for (const request of requests()) expect(request).toEqual(requests()[0]);
    await answer({ error: 'invalid-path' });
    await click(button('Start'));
    expect(requests().at(-1)?.space).toBe(SHOP);
    expect(requests().at(-1)?.launchId).not.toBe(requests()[0].launchId);
  });

  it('one nobody confirmed after its rules were allowed is repeated with them', async () => {
    await showOn(signedIn());
    await click(button('Start'));
    await answer({
      refusal: {
        reason: 'needs_confirmation',
        gains: [],
        rules: [{ key: 'r1', tool: 'open_session', effect: 'allow_starts' }],
      },
    });
    await click(button('Start session'));
    await pass(180_000);
    const allowed = requests()[1];
    expect(allowed.confirm).toEqual({ guests: [], rules: ['r1'] });
    await click(button('Start'));
    expect(requests().at(-1)).toEqual(allowed);
  });

  it('says who else will see an agent started in a shared one', async () => {
    await showOn(signedIn());
    const viewers = () => document.querySelector('.space-viewers');
    expect(viewers()).toBeNull();
    await pickSpace('shop');
    expect(viewers()?.textContent).toContain('Sam');
    expect(viewers()?.textContent).not.toContain('Alex');
    expect(viewers()?.textContent).toContain('Everyone in shop can view this');
    await click(button('Start'));
    // Whoever was named there was agreed to, so nothing asks about them again.
    expect(requests().at(-1)?.confirm).toEqual({ guests: [SAM], rules: [] });
    await answer({ error: 'unknown-agent' });
    await pickSpace('infra');
    expect(viewers()).toBeNull();
  });

  it('another person’s space of the same name is never taken for this computer’s', async () => {
    const network = createStore({
      ...signedInDirectory(),
      spaces: [space(uuid(23), 'shop', SAM, [ME]), space(SHOP, 'shop')],
    });
    await showOn(network.store, { prefill: { projectId: 'p1' } });
    await click(button('Start'));
    expect(opened()[0].space).toBe(SHOP);
  });

  it('a new one is made in the Cloud once, however often Start is pressed', async () => {
    const made = space(uuid(22), 'docs');
    const call = vi.fn(async (_route: string, ..._request: unknown[]) => ({
      ok: true,
      value: made,
    }));
    const spaces = ((route: string, ...request: unknown[]) =>
      route === 'GET machines'
        ? Promise.resolve({ ok: true, value: { machines: [] } })
        : call(route, ...request)) as never;
    await showOn(signedIn(spaces));
    await createSpace('docs');
    await click(button('Start'));
    expect(call).toHaveBeenCalledWith('POST spaces', { body: { name: 'docs', network: NETWORK } });
    await answer({ error: 'unknown-agent' });
    await click(button('Start'));
    expect(call).toHaveBeenCalledTimes(1);
    expect(opened().map((one) => one.space)).toEqual([made.id, made.id]);
    expect(h.posted.some((message) => message.type === 'project:create')).toBe(false);
  });

  it('a new one the directory doesn’t have yet isn’t missing, and is once it goes', async () => {
    const made = space(uuid(22), 'docs');
    const call = vi.fn(async (route: string) =>
      route === 'GET machines' ? { ok: true, value: { machines: [] } } : { ok: true, value: made },
    );
    const network = createStore(signedInDirectory());
    await showOn(Object.defineProperty(network.store, 'cloud', { value: { call } }));
    await createSpace('docs');
    await click(button('Start'));
    await answer({ error: 'unknown-agent' });
    network.set({ ...signedInDirectory(), revision: 2 });
    await settle();
    expect([field(), flagged(), button('Start').disabled]).toEqual(['docs', undefined, false]);
    network.set({ ...signedInDirectory(), spaces: [made] });
    await settle();
    network.set(signedInDirectory());
    await settle();
    expect([field(), flagged()]).toEqual(['docs', 'Not available here']);
  });

  it('one that can’t be made starts nothing', async () => {
    const call = vi.fn(async (_route: string) => ({ ok: false, error: 'timeout' }));
    await showOn(signedIn(call as never));
    await createSpace('docs');
    await click(button('Start'));
    expect(opened()).toEqual([]);
    expect(document.body.textContent).toContain("Couldn't create space");
  });
});

describe('this computer not saying whether it started', () => {
  const said = () => document.querySelector('.ns__error')?.textContent;
  const MAYBE = 'claude may have started on this computer';
  const ids = () => new Set(opened().map((one) => one.launchId)).size;

  it.each([
    ['no answer', () => pass(31_000)],
    ['an engine that is still finding out', () => answer({ checking: true })],
  ])('%s: asks again with the same id until it can say', async (_what, happens) => {
    await show(null);
    await pass(5000);
    await click(button('Start'));
    await happens();
    expect(said()).toBe(MAYBE);
    expect(opened()).toHaveLength(1);
    await pass(3000);
    expect(opened()).toHaveLength(2);
    await answer({ sessionId: 's1' });
    expect(ids()).toBe(1);
    expect(onStarted).toHaveBeenCalledExactlyOnceWith('s1', []);
  });

  it('its service stopping after a request went out proves nothing, so the id stays', async () => {
    await show(null);
    await pass(5000);
    await click(button('Start'));
    await answer({ checking: true });
    await pass(3000);
    await answer({ error: 'server-unavailable' });
    expect(said()).toBe(MAYBE);
    await pass(180_000);
    expect(button('Start').disabled).toBe(false);
    const asked = opened().length;
    await click(button('Start'));
    await answer({ error: 'server-unavailable' });
    expect(said()).toBe(MAYBE);
    expect(opened()).toHaveLength(asked + 1);
    expect(ids()).toBe(1);
  });

  it('its service not running means nothing was sent, so the next press is a new start', async () => {
    await show(null);
    await pass(5000);
    await click(button('Start'));
    await answer({ error: 'server-unavailable' });
    expect(said()).toContain("background service isn't running");
    await click(button('Start'));
    expect(new Set(opened().map((one) => one.launchId)).size).toBe(2);
  });

  it('signed in, the agent list is one press away', async () => {
    await show(two().store);
    await pass(5000);
    await click(button('Start'));
    await pass(31_000);
    await click(button('Agents'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenLastCalledWith({ view: 'dashboard', section: 'agents' });
  });
});

it('the folder last used on one machine is never offered on the next', async () => {
  h.machines.set(LAPTOP, createFakeMachine({ last: null }).calls);
  const held = workstation.queue('recent');
  await show(two().store);
  await pick('Machine', 'Workstation');
  await pick('Machine', 'Laptop');
  await act(async () => held[0]());
  await settle();
  expect(folders()).toEqual([]);
});

it('signed out, the space is this computer’s own', async () => {
  await show(null, { prefill: { projectId: 'p1' } });
  await pass(5000);
  await click(button('Start'));
  expect(opened()[0].projectId).toBe('p1');
  expect(opened()[0]).not.toHaveProperty('space');
});

describe('a machine that had said its remote access is off', () => {
  /** The real transport between the dialog and that machine's disk. */
  function farMachine(disk: FakeMachine, directory: Directory) {
    let refusing = false;
    let line: Channel | undefined;
    const server = createChannels({
      first: false,
      post: (f) => client.receive(f),
      accept(ch: Channel) {
        line = ch;
        ch.onMessage((body) => {
          const { id, call, args } = JSON.parse(body);
          const ask = disk.calls[String(call).split('.')[1] as keyof FakeMachine['calls']];
          void (ask as (...q: unknown[]) => Promise<unknown>)(...args).then((value) =>
            ch.send(JSON.stringify({ id, ok: true, value })),
          );
        });
      },
    });
    const client = createChannels({
      first: true,
      post: (f) => server.receive(f),
      accept: () => {
        throw Error();
      },
    });
    const dial = vi.fn(async (_to: string, kind: Channel['kind'], name: string) => {
      if (refusing) throw new ChannelClosed('remote_off');
      return client.open(kind, name);
    });
    const transport = createTransport({
      peer: { open: dial, state: () => 'online', onState: () => () => {}, onEvent: () => () => {} },
      online: () => true,
      closeViews: () => {},
    });
    transport.refresh(directory);
    h.asks = transport.personAsks;
    h.machines.set(WORKSTATION, transport.calls(WORKSTATION).folders);
    return {
      dial,
      async switchOff(staysOff = false) {
        await transport.calls(WORKSTATION).folders.recent();
        line?.close('remote_off');
        await settle();
        refusing = staysOff;
        dial.mockClear();
      },
    };
  }
  const directory = () => directoryOf([machine(WORKSTATION, 'Workstation')]);
  const open = () => show(createStore(directory()).store, { prefill: { machineId: WORKSTATION } });
  afterEach(() => {
    h.asks = () => {};
  });

  it('gives New agent its last folder, and Browse its folders, once access is back', async () => {
    const far = farMachine(workstation, directory());
    await far.switchOff();
    await open();
    expect(folders()).toEqual([WORK]);
    await click(button('Browse'));
    const rows = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(rows.map((one) => one.dataset.name)).toContain('shop');
  });

  it('is dialled once by an open folder browser while it goes on refusing', async () => {
    const far = farMachine(workstation, directory());
    await far.switchOff(true);
    await open();
    far.dial.mockClear();
    await click(button('Browse'));
    await pass(20_000);
    expect(far.dial).toHaveBeenCalledTimes(1);
  });
});

describe('the freest machine', () => {
  const inBrowser = async (network: ReturnType<typeof createStore>) => {
    h.desktop = false;
    await show(network.store);
  };
  const measured = (workstationBusy: number, laptopBusy: number) =>
    createStore(
      directoryOf([machine(WORKSTATION, 'Workstation'), machine(LAPTOP, 'Laptop')]),
      null,
      [numbers(WORKSTATION, workstationBusy), numbers(LAPTOP, laptopBusy)],
    );
  const rows = async () => {
    await click(button('Machine'));
    return items().map((one) => one.textContent);
  };
  const close = () =>
    act(async () =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );

  it('is preselected in a browser, names its pick and starts there', async () => {
    await inBrowser(measured(60, 10));
    expect(button('Machine').textContent).toBe('Freest machine Laptop');
    expect(folders()).toEqual(['/home/alex']);
    await click(button('Start'));
    expect(opened()[0].path).toBe(qualify(LAPTOP, '/home/alex'));
  });

  it('lists the least busy first with bars, and unknown last without one', async () => {
    const network = createStore(
      directoryOf([
        machine(WORKSTATION, 'Workstation'),
        machine(LAPTOP, 'Laptop'),
        machine(uuid(12), 'Attic'),
      ]),
      null,
      [numbers(WORKSTATION, 94), numbers(LAPTOP, 12)],
    );
    await inBrowser(network);
    await pass(2000);
    expect(await rows()).toEqual(['Freest machineLaptop', 'Laptop12%', 'Workstation94%', 'Attic']);
    expect(document.querySelectorAll('.ctxmenu .load-bar')).toHaveLength(2);
    expect(document.querySelectorAll('.ctxmenu .load-bar--full')).toHaveLength(1);
  });

  it('keeps the order of an open menu while the numbers change', async () => {
    const network = measured(60, 10);
    await inBrowser(network);
    await click(button('Machine'));
    network.measured.facts = [numbers(WORKSTATION, 5), numbers(LAPTOP, 70)];
    await pass(5000);
    expect(items().map((one) => one.textContent)).toEqual([
      'Freest machineLaptop',
      'Laptop70%',
      'Workstation5%',
    ]);
    await close();
    expect(button('Machine').textContent).toBe('Freest machine Laptop');
  });

  it('waits at most 2 seconds for first numbers, and holds Start meanwhile', async () => {
    await inBrowser(two());
    expect(button('Machine').textContent).toBe('Freest machine');
    expect(button('Start').disabled).toBe(true);
    await pass(2000);
    expect(button('Machine').textContent).toBe('Freest machine Laptop');
    expect(button('Start').disabled).toBe(false);
  });

  it('is offered in Desktop, which keeps this computer until it is chosen', async () => {
    await show(measured(60, 10).store);
    expect(button('Machine').textContent).toBe('This computer');
    await pick('Machine', 'Freest machine');
    expect(button('Machine').textContent).toBe('Freest machine Laptop');
    expect(folders()).toEqual(['/home/alex']);
  });

  it('counts this computer under the numbers of its directory entry', async () => {
    const network = createStore(
      directoryOf([machine(WORKSTATION, 'Workstation'), machine(LAPTOP, 'Laptop')]),
      LAPTOP,
      [numbers(WORKSTATION, 60), numbers(LAPTOP, 10)],
    );
    await show(network.store);
    expect(await rows()).toEqual([
      'Freest machineThis computer',
      'This computer10%',
      'Workstation60%',
    ]);
    await close();
    await pick('Machine', 'Freest machine');
    expect(button('Machine').textContent).toBe('Freest machine This computer');
  });

  it('picks again only when the pick can no longer be used, and asks for that folder', async () => {
    const network = measured(60, 10);
    await inBrowser(network);
    network.set(
      directoryOf([
        machine(WORKSTATION, 'Workstation'),
        machine(LAPTOP, 'Laptop', { online: false }),
      ]),
    );
    await settle();
    expect(button('Machine').textContent).toBe('Freest machine Workstation');
    expect(folders()).toEqual([WORK]);
  });

  it('keeps the pick of a start nobody confirmed, so asking again can’t start a second', async () => {
    const network = measured(60, 10);
    await inBrowser(network);
    await click(button('Start'));
    await pass(180_000);
    network.set(
      directoryOf([
        machine(WORKSTATION, 'Workstation'),
        machine(LAPTOP, 'Laptop', { online: false }),
      ]),
    );
    await settle();
    expect(button('Machine').textContent).toBe('Freest machine Laptop');
  });

  const split = () =>
    createStore(
      directoryOf([
        machine(WORKSTATION, 'Workstation', {
          agents: [{ cli: 'claude', state: 'ready', firstMessage: true, version: null }],
        }),
        machine(LAPTOP, 'Laptop', {
          agents: [{ cli: 'codex', state: 'ready', firstMessage: true, version: null }],
        }),
      ]),
      null,
      [numbers(WORKSTATION, 60), numbers(LAPTOP, 10)],
    );

  it('keeps the program when a machine is chosen, and says why the others can’t be', async () => {
    await show(split().store);
    expect(await rows()).toEqual([
      'Freest machineWorkstation',
      'Workstation60%',
      'This computer',
      'LaptopNo Claude Code',
    ]);
    expect(items().at(-1)?.disabled).toBe(true);
    await close();
    await pick('Machine', 'Workstation');
    expect(button('Agent').textContent).toBe('Claude Code');
  });

  it('offers a program another machine has ready, and picks a machine for it', async () => {
    await show(split().store);
    await pick('Machine', 'Workstation');
    await pick('Agent', 'Codex');
    expect(button('Agent').textContent).toBe('Codex');
    expect(button('Machine').textContent).toBe('Freest machine Laptop');
    await click(button('Start'));
    expect(opened()[0]).toMatchObject({ agentId: 'codex', path: qualify(LAPTOP, '/home/alex') });
  });

  it('can’t be chosen when no machine can be used', async () => {
    const off = { online: false };
    await show(createStore(directoryOf([machine(WORKSTATION, 'Workstation', off)])).store, {
      ctx: { ...ctx, agents: [], launchers: [] },
    });
    await click(button('Machine'));
    expect(items()[0].textContent).toBe('Freest machine');
    expect(items()[0].disabled).toBe(true);
  });
});
