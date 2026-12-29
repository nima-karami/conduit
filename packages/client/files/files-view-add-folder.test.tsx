// @vitest-environment jsdom
import type { Directory } from '@conduit/protocol/network/directory';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSignedOutNetwork } from '../shell/signed-out-network';

const posted = vi.hoisted(() => [] as WebviewToHost[]);
const move = vi.hoisted(() => vi.fn());
const listeners = vi.hoisted(() => new Set<(m: HostToWebview) => void>());
vi.mock('../bridge', async (orig) => ({
  ...(await orig<typeof import('../bridge')>()),
  fsDndMove: move,
  post: (m: WebviewToHost) => posted.push(m),
  subscribe: (fn: (m: HostToWebview) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
}));

const dialogs = vi.hoisted(() => vi.fn());
vi.mock('../folder-browser/remote-add-folder', async (orig) => {
  const real = await orig<typeof import('../folder-browser/remote-add-folder')>();
  return {
    ...real,
    RemoteAddFolder(props: Parameters<typeof real.RemoteAddFolder>[0]) {
      dialogs(props);
      return real.RemoteAddFolder(props);
    },
  };
});

import type { MenuItem, MenuState } from '../components/context-menu';
import { createTreeStore } from '../prewarm/tree-store';
import type { FolderSectionModel } from '../sessions/session-sections';
import { SettingsProvider } from '../settings/settings';
import { NetworkStoreContext } from '../shell/seams';
import { FilesView, type FilesViewHandle } from './files-view';

const MAC = '00000000-0000-4000-8000-000000000010';
const ME = '00000000-0000-4000-8000-000000000001';
const noop = () => {};
const menu: { items: MenuState['items'] } = { items: [] };
const home: FolderSectionModel = {
  key: '/w',
  path: '/w',
  kind: 'home',
  missing: false,
  name: 'w',
  label: 'w',
};
const attached: FolderSectionModel = {
  ...home,
  key: '/x',
  path: '/x',
  kind: 'attached',
  name: 'x',
  label: 'x',
};
const pane: { current: FilesViewHandle | null } = { current: null };
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  posted.length = 0;
  menu.items = [];
  vi.unstubAllGlobals();
});

async function show(
  sessionId: string,
  access: 'owner' | 'control-start' = 'owner',
  sections = [home],
  trees = createTreeStore(),
) {
  const directory: Directory = {
    revision: 1,
    me: ME,
    networks: [],
    machines: [
      {
        id: MAC,
        owner: ME,
        name: 'Mac',
        system: 'darwin',
        form: 'full',
        version: '1.0.0',
        online: true,
        lastSeen: 0,
        remoteAccess: true,
        access,
        agents: [],
      },
    ],
    sessions: [],
    connections: [],
    spaces: [],
    people: [],
  };
  const store = {
    ...createSignedOutNetwork(),
    directory: () => directory,
    status: () => 'online' as const,
  };
  await act(async () =>
    root.render(
      <NetworkStoreContext value={store}>
        <SettingsProvider>
          <FilesView
            sessionId={sessionId}
            sections={sections}
            folderUi={{ trees, collapsed: new Set() }}
            activeTarget={null}
            rowChanges={new Map()}
            osDropSeam={false}
            filesPaneRef={pane}
            searchPaneRef={{ current: null }}
            onOpenFile={noop}
            onOpenMatch={noop}
            setMenu={(m) => {
              menu.items = typeof m === 'function' || !m ? menu.items : m.items;
            }}
            revealPath={noop}
            openExternalApp={noop}
            openWithChooser={noop}
            openAsSession={noop}
            copyToClipboard={noop}
            onDelete={noop}
            onRenamed={noop}
          />
        </SettingsProvider>
      </NetworkStoreContext>,
    ),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Folder actions for w"]')?.click(),
  );
}
const add = () =>
  menu.items.filter((i): i is MenuItem => 'label' in i).find((i) => i.label === 'Add folder…');
const picked = () => posted.filter((m) => m.type === 'folder:pick');

it("on this computer, asks for a folder with the system's own dialog", async () => {
  await show('s1');
  await act(async () => add()?.onClick?.());
  expect(picked()).toHaveLength(1);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("on another machine, browses that machine's folders", async () => {
  await show(qualify(MAC, 's1'));
  await act(async () => add()?.onClick?.());
  expect(picked()).toHaveLength(0);
  expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(
    'Choose a folder',
  );
});

it('adds to the agent it was opened for, also when another one is in front by then', async () => {
  await show(qualify(MAC, 's1'));
  await act(async () => add()?.onClick?.());
  await show(qualify(MAC, 's2'));
  expect(dialogs.mock.lastCall?.[0].sessionId).toBe(qualify(MAC, 's1'));
});

it("is not offered on somebody else's machine", async () => {
  await show(qualify(MAC, 's1'), 'control-start');
  expect(add()).toBeUndefined();
});

it('keeps files that were cut while an earlier paste was still running', async () => {
  const trees = createTreeStore();
  const release = trees.hold('/w');
  trees.set('/w', '/w', [
    { name: 'to', kind: 'dir' },
    { name: 'a.txt', kind: 'file' },
    { name: 'b.txt', kind: 'file' },
  ]);
  release();
  const moved = Promise.withResolvers<{ ok: true; path: string }>();
  move.mockReturnValueOnce(moved.promise).mockResolvedValue({ ok: true, path: '/w/to/b.txt' });
  await show('s1', 'owner', [home], trees);
  const choose = async (path: string, label: string) => {
    await act(async () =>
      host
        .querySelector(`.filerow[data-path="${path}"]`)
        ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
    );
    const item = menu.items.find((i): i is MenuItem => 'label' in i && i.label === label);
    await act(async () => item?.onClick?.());
  };
  await choose('/w/a.txt', 'Cut');
  await choose('/w/to', 'Paste into folder');
  await choose('/w/b.txt', 'Cut');
  await act(async () => moved.resolve({ ok: true, path: '/w/to/a.txt' }));
  await choose('/w/to', 'Paste into folder');
  expect(move.mock.calls.map(([from]) => from)).toEqual(['/w/a.txt', '/w/b.txt']);
});

it('gives the panel’s + the same choice', async () => {
  await show('s1');
  await act(async () => pane.current?.attach?.());
  expect(picked()).toHaveLength(1);
  await show(qualify(MAC, 's1'), 'control-start');
  expect(pane.current?.attach).toBeUndefined();
});

const sectionOf = (name: string) =>
  host.querySelector<HTMLElement>(`.files-section[aria-label="${name}"]`);
/** The row of a new file waits for its folder. */
const read = () =>
  act(async () => {
    for (const path of ['/w', '/x']) {
      for (const tell of listeners) tell({ type: 'dirEntries', path, entries: [] });
    }
  });
const draftIn = (name: string) => sectionOf(name)?.querySelector('input') ?? null;

it('makes a new file in the first folder, and then in the one used last', async () => {
  await show('s1', 'owner', [home, attached]);
  await read();
  await act(async () => pane.current?.create?.('file'));
  expect([draftIn('w') !== null, draftIn('x') !== null]).toEqual([true, false]);

  await show('s2', 'owner', [home, attached]);
  await read();
  await act(async () => sectionOf('x')?.querySelector('button')?.focus());
  await act(async () => pane.current?.create?.('dir'));
  expect(draftIn('x')).not.toBeNull();
});

it('has nowhere to make a file without a folder', async () => {
  await show('s1', 'owner', []);
  expect(pane.current?.create).toBeUndefined();
});

it('reads every folder again on Refresh', async () => {
  await show('s1', 'owner', [home, attached]);
  posted.length = 0;
  await act(async () => pane.current?.refresh());
  expect(posted.flatMap((m) => (m.type === 'readDir' ? [m.path] : []))).toEqual(['/w', '/x']);
});
