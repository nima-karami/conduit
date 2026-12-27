// @vitest-environment jsdom
import type { Directory, MachineEntry } from '@conduit/protocol/network/directory';
import type { HostCalls } from '@conduit/workspace/contracts/client-host';
import type { WebviewToHost } from '@conduit/workspace/protocol';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installTransport } from '../bridge';
import { createFakeMachine } from '../folder-browser/folder-calls.fake';
import { type NetworkStore, NetworkStoreContext } from '../shell/seams';
import { NewSessionModal } from './new-session-modal';

// Nothing of the bridge is replaced here: what a signed-in browser counts as is what is tested.
const me = crypto.randomUUID();
const entry = (name: string): MachineEntry => ({
  id: crypto.randomUUID(),
  owner: me,
  name,
  system: 'linux-x64' as never,
  form: 'lite',
  version: '1.0.0',
  online: true,
  lastSeen: 0,
  remoteAccess: true,
  access: 'owner',
  agents: [{ cli: 'claude', state: 'ready', firstMessage: true, version: null }],
});
const machines = [entry('Workstation'), entry('Laptop')];
const full: Directory = {
  revision: 1,
  me,
  networks: [],
  machines,
  sessions: [],
  connections: [],
  spaces: [],
  people: [],
};
let directory = full;
const listeners = new Set<() => void>();
const store: NetworkStore = {
  directory: () => directory,
  status: () => 'online',
  preferences: () => null,
  setPreferences() {},
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  thisMachine: null,
  retry() {},
  origin: null,
  cloud: {
    call: async (route, ..._request) => {
      if (route !== 'GET machines') throw new Error('The dialog must not call the Cloud');
      const machines = full.machines.map(({ id }) => ({
        id,
        added: null,
        icon: null,
        capacity: { processors: 8, memory: 2, arch: 'x64' },
        load: {
          processor: 10,
          processorRecent: 10,
          memoryUsed: 1,
          memoryTotal: 2,
          starting: 0,
        },
      }));
      return { ok: true, value: { machines } } as never;
    },
    library: async () => {
      throw new Error('The dialog must not call the Cloud');
    },
  },
};
const posted: WebviewToHost[] = [];
let cleanup = () => {};
beforeEach(async () => {
  directory = full;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const calls = {
    folders: createFakeMachine().calls,
    config: async () => ({ ok: false, error: 'peer_unreachable', message: '' }),
  } as Partial<HostCalls> as HostCalls;
  const uninstall = installTransport({
    post: (message) => posted.push(message),
    subscribe: () => () => {},
    calls: () => calls,
    control() {},
    personAsks() {},
    shell: {
      tray: false,
      globalShortcut: false,
      systemPicker: false,
      webTabs: false,
      startWithComputer: false,
      windowControls: false,
      nativeDrag: false,
    },
    attachSession: async () => false,
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    root.unmount();
    host.remove();
    uninstall();
  };
  await act(async () =>
    root.render(
      <NetworkStoreContext value={store}>
        <NewSessionModal
          prefill={{}}
          ctx={{
            active: undefined,
            sessions: [],
            projects: [],
            repos: [],
            agents: [],
            launchers: [],
            defaultAgentId: '',
          }}
          onClose={() => {}}
          onStarted={() => {}}
        />
      </NetworkStoreContext>,
    ),
  );
});
afterEach(async () => {
  await act(async () => cleanup());
  posted.length = 0;
  vi.unstubAllGlobals();
});
const click = (name: string) =>
  act(async () => {
    const found = [...document.querySelectorAll('button')].find(
      (one) => (one.getAttribute('aria-label') ?? one.textContent) === name,
    );
    if (!found) throw new Error(`no button ${name}`);
    found.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    found.click();
  });

it('a signed-in browser reads a role brief from a file of its own', async () => {
  await click('Role brief');
  await click('File');
  expect(document.querySelector('input[aria-label="Role brief file"]')).toBeNull();
  const field = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!field) throw new Error('no file field');
  document.querySelector<HTMLElement>('.ns-brief__file button')?.focus();
  const file = new File([], 'reviewer.md');
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => new TextEncoder().encode('Review every import.').buffer,
  });
  Object.defineProperty(field, 'files', { value: [file] });
  await act(async () => field.dispatchEvent(new Event('change', { bubbles: true })));
  expect(document.querySelector<HTMLTextAreaElement>('.ns-brief__text')?.value).toBe(
    'Review every import.',
  );
  // Browse, which had the focus, is gone.
  expect(document.activeElement).toBe(document.querySelector('.ns-brief__text'));
  expect(posted.map((message) => message.type)).not.toContain('file:pick');
});

it('a signed-in browser offers no computer of its own, and starts on one that is there', async () => {
  await click('Machine');
  const offered = [...document.querySelectorAll('.ctxmenu__item')].map((one) => one.textContent);
  expect(offered).toEqual(['Freest machineLaptop', 'Laptop10%', 'Workstation10%']);
});

it('offers no computer of its own either once the last machine is gone', async () => {
  await click('Machine');
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')]
      .find((one) => one.textContent?.startsWith('Workstation'))
      ?.click(),
  );
  await act(async () => {
    directory = { ...full, machines: [] };
    for (const changed of listeners) changed();
  });
  await click('Machine');
  const offered = [...document.querySelectorAll('.ctxmenu__item')].map((one) => one.textContent);
  expect(offered).toEqual(['Freest machine', 'Machine unavailable']);
});
