// @vitest-environment jsdom
import type { Directory, MachineEntry } from '@conduit/protocol/network/directory';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  listeners: new Set<(m: HostToWebview) => void>(),
  calls: undefined as unknown,
}));
vi.mock('../bridge', () => ({
  isDesktop: true,
  personAsks: () => {},
  post: (m: WebviewToHost) => h.posted.push(m),
  subscribe: (cb: (m: HostToWebview) => void) => {
    h.listeners.add(cb);
    return () => h.listeners.delete(cb);
  },
}));
vi.mock('../host/folders', () => ({ foldersOn: () => h.calls }));

import { type NetworkStore, NetworkStoreContext } from '../shell/seams';
import { createFakeMachine } from './folder-calls.fake';
import { RemoteAddFolder } from './remote-add-folder';

const ME = '00000000-0000-4000-8000-000000000001';
const MACHINE = '00000000-0000-4000-8000-000000000010';
const SESSION = qualify(MACHINE, 's1');
const API = '/home/alex/work/api';
const EVERYONE = 'Everyone with access to this session can see this folder';

const storeFor = (access: 'owner' | 'control-start'): NetworkStore => {
  const machine: MachineEntry = {
    id: MACHINE,
    owner: ME,
    name: 'Workstation',
    system: 'linux',
    form: 'lite',
    version: '1.0.0',
    online: true,
    lastSeen: 0,
    remoteAccess: true,
    access,
    agents: [],
  };
  const directory: Directory = {
    revision: 1,
    me: ME,
    networks: [],
    machines: [machine],
    sessions: [],
    connections: [],
    spaces: [],
    people: [],
  };
  return {
    directory: () => directory,
    status: () => 'online',
    preferences: () => null,
    setPreferences() {},
    thisMachine: null,
    subscribe: () => () => {},
    retry() {},
    origin: null,
    cloud: {
      // Only the machines' icons.
      call: async (route, ..._request) => {
        if (route !== 'GET machines') throw new Error('Adding a folder must not call the Cloud');
        return { ok: false, error: 'cloud_unreachable' };
      },
      library: async () => {
        throw new Error('Adding a folder must not call the Cloud');
      },
    },
  };
};

let host: HTMLDivElement;
let root: Root;
const onAdded = vi.fn();
const onClose = vi.fn();
const settle = () => act(async () => vi.advanceTimersByTimeAsync(0));
async function show(access: 'owner' | 'control-start' = 'owner', replacing?: string) {
  const store = storeFor(access);
  await act(async () =>
    root.render(
      <NetworkStoreContext value={store}>
        <RemoteAddFolder
          sessionId={SESSION}
          replacing={replacing}
          onAdded={onAdded}
          onClose={onClose}
        />
      </NetworkStoreContext>,
    ),
  );
  await settle();
}
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find(
    (one) =>
      !one.closest('[hidden]') && (one.getAttribute('aria-label') ?? one.textContent) === name,
  );
  if (!found) throw new Error(`no button ${name}`);
  return found;
};
async function click(target: HTMLElement) {
  await act(async () => target.click());
  await settle();
}
async function choose(name: string) {
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (one) => one.dataset.name === name,
  );
  if (!row) throw new Error(`no folder ${name}`);
  await click(row);
  await click(button('Choose'));
}
const chooseApi = () => choose('api');
const adds = () => h.posted.filter((m) => m.type === 'session:addRoot');
async function answer(reply: { ok: boolean; reason?: 'duplicate' }) {
  const requestId = adds().at(-1)?.requestId ?? -1;
  await act(async () => {
    for (const listener of [...h.listeners])
      listener({ type: 'session:opResult', requestId, ...reply });
  });
  await settle();
}

beforeEach(() => {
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
  h.calls = createFakeMachine().calls;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  h.posted.length = 0;
  h.listeners.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('says who will see the folder before anything is added', async () => {
  await show();
  await chooseApi();
  expect(document.body.textContent).toContain(EVERYONE);
  expect(document.body.textContent).toContain(API);
  expect(adds()).toEqual([]);
  await click(button('Add folder'));
  expect(adds()).toMatchObject([
    { type: 'session:addRoot', sessionId: SESSION, path: qualify(MACHINE, API) },
  ]);
  await answer({ ok: true });
  expect(onAdded).toHaveBeenCalledWith(qualify(MACHINE, API));
});

it('is only for the owner of the machine', async () => {
  await show('control-start');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('Back from the warning keeps the browser where it was, with nothing added', async () => {
  await show();
  await chooseApi();
  await click(button('Back'));
  expect(button('Choose')).toBeDefined();
  expect(document.activeElement?.getAttribute('role')).toBe('listbox');
  expect(document.body.textContent).not.toContain(EVERYONE);
  expect(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((one) => one.dataset.name),
  ).toContain('api');
  expect(adds()).toEqual([]);
  expect(onClose).not.toHaveBeenCalled();
});

it('a refusal is said in place, and two clicks ask once', async () => {
  await show();
  await chooseApi();
  await act(async () => {
    button('Add folder').click();
    button('Add folder').click();
  });
  expect(adds()).toHaveLength(1);
  await answer({ ok: false, reason: 'duplicate' });
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'api is already in this session',
  );
  expect(onAdded).not.toHaveBeenCalled();
  expect(button('Add folder').disabled).toBe(false);
});

it('a late refusal for one folder never shows beside another', async () => {
  await show();
  await chooseApi();
  await click(button('Add folder'));
  await click(button('Back'));
  await choose('infra');
  await answer({ ok: false, reason: 'duplicate' });
  expect(document.body.textContent).toContain('/home/alex/work/infra');
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await click(button('Add folder'));
  expect(adds()).toHaveLength(2);
});

it('no answer doesn’t say it failed, and trying again finds out', async () => {
  await show();
  await chooseApi();
  await click(button('Add folder'));
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  const said = () => document.querySelector('[role="alert"]')?.textContent;
  expect(said()).toBe('api may have been added');
  await click(button('Add folder'));
  await answer({ ok: false, reason: 'duplicate' });
  expect(said()).toBe('api is already in this session');
});

it('puts the chosen folder in the place of a missing one, and says when the machine cannot', async () => {
  const gone = qualify(MACHINE, '/home/alex/old');
  await show('owner', gone);
  await chooseApi();
  expect(document.body.textContent).toContain(EVERYONE);
  const locates = () => h.posted.filter((m) => m.type === 'session:locateFolder');
  const reply = async (result: { ok: boolean; reason?: 'server-unavailable' }) => {
    const requestId = locates().at(-1)?.requestId ?? -1;
    await act(async () => {
      for (const listener of [...h.listeners])
        listener({ type: 'session:locateResult', requestId, ...result });
    });
    await settle();
  };
  await click(button('Use this folder'));
  await reply({ ok: false, reason: 'server-unavailable' });
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'Workstation is offline or needs a newer Conduit',
  );
  expect(onAdded).not.toHaveBeenCalled();
  await click(button('Use this folder'));
  await reply({ ok: true });
  expect(onAdded).toHaveBeenCalledWith(qualify(MACHINE, API));
  expect(adds()).toEqual([]);
  const asked = { sessionId: SESSION, path: gone, to: qualify(MACHINE, API) };
  expect(locates()).toMatchObject([asked, asked]);
});
