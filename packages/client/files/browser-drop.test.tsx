// @vitest-environment jsdom
import type { Directory } from '@conduit/protocol/network/directory';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { Upload } from '@conduit/workspace/contracts/upload';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { __resetToastsForTest, getToastsSnapshot } from '../overlays/toast-store';
import { NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import { useBrowserDrop } from './browser-drop';

const upload = vi.hoisted(() => vi.fn<Upload>());
vi.mock('../bridge', () => ({ callsOn: () => ({ upload }) }));

const machine = {
  id: '00000000-0000-4000-8000-000000000010',
  owner: '00000000-0000-4000-8000-000000000001',
  name: 'Build laptop',
  system: 'linux',
  form: 'full',
  version: '1',
  online: true,
  lastSeen: 0,
  remoteAccess: true,
  access: 'owner',
  agents: [],
} as const;
const session = {
  machine: machine.id,
  session: 's',
  access: 'owner',
  title: 'Agent',
  space: null,
  harness: 'shell',
  state: 'working',
  openedBy: null,
  controller: null,
  lastActivity: 0,
} as const;

function drop() {
  const children = ['a.txt', 'b.txt', 'c.txt'].map((name) => ({
    name,
    isDirectory: false,
    isFile: true,
    file: (done: (file: File) => void) =>
      done({
        name,
        size: 1,
        slice: () => ({ arrayBuffer: async () => new Uint8Array([1]).buffer }),
      } as unknown as File),
  }));
  const readEntries = vi
    .fn()
    .mockImplementationOnce((done) => done(children))
    .mockImplementation((done) => done([]));
  const folder = {
    name: 'Project folder',
    isDirectory: true,
    isFile: false,
    createReader: () => ({ readEntries }),
  };
  const later = new File(['1'], 'later.txt');
  return {
    items: [
      { kind: 'file', webkitGetAsEntry: () => folder },
      { kind: 'file', getAsFile: () => later },
    ],
  } as unknown as DataTransfer;
}

it.each([
  ['access', 'You no longer have access to upload here.'],
  ['offline', 'Could not reach Build laptop.'],
  ['loading', 'Could not reach Build laptop.'],
  ['channel', 'Could not reach Build laptop.'],
])(
  'stops a folder drop with one item-specific error when %s changes mid-transfer',
  async (condition, message) => {
    let directory: Directory | null = {
      revision: 1,
      me: machine.owner,
      networks: [],
      machines: [{ ...machine, agents: [] }],
      sessions: [session],
      connections: [],
      spaces: [],
      people: [],
    };
    const listeners = new Set<() => void>();
    const network = {
      ...createSignedOutNetwork(),
      directory: () => directory,
      status: () => (directory ? ('online' as const) : ('loading' as const)),
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    __resetToastsForTest();
    upload.mockReset().mockImplementation(async (part) => {
      if (part.entry === 'append' && directory) {
        if (condition === 'channel') return { ok: false, error: 'Offline', code: 'offline' };
        if (condition === 'access') directory = { ...directory, sessions: [] };
        else if (condition === 'offline')
          directory = {
            ...directory,
            machines: [{ ...machine, online: false, agents: [] }],
            sessions: [],
          };
        else directory = null;
        for (const listener of listeners) listener();
      }
      return { ok: true, path: '/project/Project folder' };
    });
    const sid = qualify(machine.id, session.session);
    let send!: ReturnType<typeof useBrowserDrop>;
    function Target() {
      send = useBrowserDrop(sid);
      return null;
    }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const react = createRoot(document.createElement('div'));
    try {
      await act(async () =>
        react.render(
          <NetworkStoreContext value={network}>
            <Target />
          </NetworkStoreContext>,
        ),
      );
      send(drop(), qualify(machine.id, '/project'));
      await vi.waitFor(() =>
        expect(upload.mock.calls.map(([p]) => p.entry)).toEqual(['begin', 'append', 'cancel']),
      );
      expect(getToastsSnapshot().map((toast) => toast.message)).toEqual([
        `Couldn't add Project folder: ${message}`,
      ]);
    } finally {
      await act(async () => react.unmount());
      __resetToastsForTest();
    }
  },
);
