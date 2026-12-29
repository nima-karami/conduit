// @vitest-environment jsdom
import '../../components/loading-dom.testing';
import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { AppliedState, Collection } from '@conduit/protocol/network/library';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { MenuEntry } from '../../components/context-menu';
import { Unanswered } from '../../host/remote-session';
import { loadEverything } from '../../on-demand';
import type { Place } from '../../shell/seams';
import type { FolderPreview, LibraryMachine, LocalStatus } from './machine';
import { LibraryBridge } from './machine';
import { librarySection } from './section';

const state = vi.hoisted(() => ({
  here: null as string | null,
  online: true,
  network: 'network',
  cloud: { library: vi.fn(), call: vi.fn() },
  library: new Map<string, unknown>(),
}));
vi.mock('../../shell/seams', async () => {
  const { createContext } = await import('react');
  const machine = (id: string, name: string, access = 'owner') => ({
    id,
    name,
    access,
    owner: access === 'owner' ? 'me' : 'sam',
    form: 'desktop',
    online: state.online,
    remoteAccess: true,
    agents: [],
  });
  let directory: { online: boolean; network: string; value: object } | undefined;
  const read = () => {
    if (directory?.online !== state.online || directory.network !== state.network)
      directory = {
        online: state.online,
        network: state.network,
        value: {
          me: 'me',
          revision: 1,
          networks: [{ id: state.network, owner: 'me' }],
          machines: [
            machine('desk', 'Desk'),
            machine('mac', 'Mac'),
            machine('sams', 'Sams', 'control-start'),
          ],
          people: [],
          spaces: [],
          sessions: [],
          connections: [],
        },
      };
    return directory.value;
  };
  const store = {
    cloud: state.cloud,
    get thisMachine() {
      return state.here;
    },
    subscribe: () => () => {},
    directory: read,
    preferences: () => null,
    status: () => 'up',
  };
  return {
    NavigationContext: createContext(null),
    NetworkStoreContext: createContext(store),
    useNetworkStore: () => store,
    useDirectory: read,
  };
});
vi.mock('../../bridge', () => ({
  callsOn: (id: string) => ({ library: state.library.get(id), folders: { machine: id } }),
}));
vi.mock('../../folder-browser/folder-browser', () => ({
  FolderBrowser: (props: {
    machine: { name: string };
    calls: { machine: string };
    busy?: boolean;
    onChoose(path: string): void;
  }) => (
    <button data-busy={props.busy || undefined} onClick={() => props.onChoose('/work/notes')}>
      {`Choose on ${props.machine.name} (${props.calls.machine})`}
    </button>
  ),
}));

const preview: FolderPreview = {
  token: 't',
  collection: { id: 'notes-id', name: 'notes', paths: ['notes'] },
  name: 'notes',
  files: ['notes/a.md'],
  excluded: [],
  total: 4,
  agentRoles: [],
};
function fakeLibrary(over: Partial<LocalStatus> = {}) {
  return {
    status: vi.fn<LibraryMachine['status']>(async () => ({
      folders: [],
      imports: [],
      roles: [],
      unsent: 0,
      refused: [],
      ...over,
    })),
    folder: vi.fn<LibraryMachine['folder']>(async () => preview),
    connect: vi.fn<LibraryMachine['connect']>(async () => []),
    disconnect: vi.fn<LibraryMachine['disconnect']>(async () => {}),
    locate: vi.fn<LibraryMachine['locate']>(async () => {}),
    resolveFolder: vi.fn<LibraryMachine['resolveFolder']>(async () => {}),
    preview: vi.fn<LibraryMachine['preview']>(),
    confirm: vi.fn<LibraryMachine['confirm']>(),
    compare: vi.fn<LibraryMachine['compare']>(),
    folderCompare: vi.fn<LibraryMachine['folderCompare']>(),
    resolve: vi.fn<LibraryMachine['resolve']>(),
    off: vi.fn<LibraryMachine['off']>(),
    discard: vi.fn<LibraryMachine['discard']>(),
  };
}
const missing = {
  folders: [{ prefix: 'Docs', state: 'unavailable' as const, conflicts: [] }],
};

let collections: Collection[] = [];
let changes: object[] = [];
let applied: AppliedState[] = [];
// As Desktop does before it first paints.
beforeAll(loadEverything);
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.here = null;
  state.online = true;
  state.network = 'network';
  collections = [];
  changes = [];
  applied = [];
  state.library.clear();
  state.cloud.call.mockResolvedValue({ ok: true, value: [] });
  state.cloud.library.mockImplementation(
    async (_: string, route: string, request?: { body?: Record<string, unknown> }) => ({
      ok: true,
      value:
        route === 'PUT collections/:id'
          ? request?.body
          : route === 'GET current'
            ? null
            : route === 'GET collections'
              ? collections
              : route === 'GET changes'
                ? changes
                : route === 'GET applied'
                  ? applied
                  : [],
    }),
  );
});
let cleanup = () => {};
afterEach(async () => {
  await act(async () => cleanup());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

let menu: readonly MenuEntry[] = [];
function Frame({ page }: { page?: 'machines' }) {
  const place: Place = { view: 'dashboard', section: 'library', page };
  const { header, content } = librarySection.useView(place);
  menu = header.add && 'menu' in header.add ? header.add.menu : [];
  return content;
}
async function render(here?: LibraryMachine, page?: 'machines') {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    root.unmount();
    host.remove();
  };
  const bridge = { machine: here };
  const again = (now = page) =>
    act(async () =>
      root.render(
        <LibraryBridge.Provider value={bridge}>
          <Frame page={now} />
        </LibraryBridge.Provider>,
      ),
    );
  await again();
  return again;
}
const labels = () => menu.map((entry) => entry.label);
const add = (label: string) =>
  act(async () => {
    const entry = menu.find((one) => one.label === label);
    if (!entry?.onClick) throw Error(`Missing ${label} in ${labels().join(', ')}`);
    entry.onClick();
  });
const click = (name: string) =>
  act(async () => {
    const button = [...document.querySelectorAll('button')].find(
      (one) => one.textContent === name || one.getAttribute('aria-label') === name,
    );
    if (!button) throw Error(`Missing ${name} in ${document.body.textContent}`);
    button.click();
  });
const pressEscape = () =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
const dialog = () => document.querySelector('[role=dialog]')?.getAttribute('aria-label') ?? null;

it('adds a folder of another machine with the path picked in its folder browser', async () => {
  const mac = fakeLibrary();
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  await render();
  expect(labels()).toEqual(['New file', 'Upload', 'Folder on Desk…', 'Folder on Mac…']);
  await add('Folder on Mac…');
  expect(mac.folder).not.toHaveBeenCalled();
  await click('Choose on Mac (mac)');
  expect(mac.folder).toHaveBeenCalledWith({ network: 'network', root: '/work/notes' });
  expect(dialog()).toBe('Add notes from Mac');
  await click('Add to Library');
  expect(mac.connect).toHaveBeenCalledWith({
    network: 'network',
    token: 't',
    collection: 'notes-id',
  });
  expect(dialog()).toBeNull();
});

it('keeps the picker of the system at the computer itself', async () => {
  state.here = 'desk';
  const desk = fakeLibrary();
  state.library.set('mac', fakeLibrary());
  await render(desk);
  expect(labels()).toEqual(['New file', 'Upload', 'Folder…', 'Folder on Mac…']);
  await add('Folder…');
  expect(desk.folder).toHaveBeenCalledWith({ network: 'network' });
  await click('Add to Library');
  expect(desk.connect).toHaveBeenCalledOnce();
});

it('locates a folder of another machine there', async () => {
  const mac = fakeLibrary(missing);
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  await render();
  await click('Locate');
  await click('Choose on Mac (mac)');
  expect(mac.locate).toHaveBeenCalledWith({
    network: 'network',
    prefix: 'Docs',
    root: '/work/notes',
  });
  expect(dialog()).toBeNull();
  expect(mac.status.mock.calls.length).toBeGreaterThan(1);
});

it('locates a folder of this computer with the picker of the system', async () => {
  state.here = 'desk';
  const desk = fakeLibrary(missing);
  state.library.set('mac', fakeLibrary());
  await render(desk);
  await click('Locate');
  expect(desk.locate).toHaveBeenCalledWith({ network: 'network', prefix: 'Docs' });
});

it('a folder located late leaves the picker opened since alone', async () => {
  const mac = fakeLibrary(missing);
  const desk = fakeLibrary({ folders: [{ prefix: 'Notes', state: 'unavailable', conflicts: [] }] });
  const late = Promise.withResolvers<void>();
  mac.locate.mockReturnValue(late.promise);
  state.library.set('desk', desk).set('mac', mac);
  await render();
  const locate = (at: number) =>
    act(async () =>
      [...document.querySelectorAll('button')]
        .filter((one) => (one.getAttribute('aria-label') ?? one.textContent) === 'Locate')
        [at].click(),
    );
  await locate(1);
  await click('Choose on Mac (mac)');
  await pressEscape();
  await locate(0);
  await act(async () => late.resolve());
  await click('Choose on Desk (desk)');
  expect(desk.locate).toHaveBeenCalledOnce();
});

it('disconnects a folder on the machine that has it', async () => {
  const desk = fakeLibrary();
  const mac = fakeLibrary(missing);
  state.library.set('desk', desk).set('mac', mac);
  await render();
  await click('Disconnect');
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find(
    (one) => one.textContent === 'Disconnect',
  );
  await act(async () => confirm?.click());
  expect(mac.disconnect).toHaveBeenCalledWith({ network: 'network', prefix: 'Docs' });
  expect(desk.disconnect).not.toHaveBeenCalled();
});

it('the fill slides from a file to a file in conflict', async () => {
  delete document.documentElement.dataset.softwareRendering;
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('requestAnimationFrame', () => 1);
  const mac = fakeLibrary({
    folders: [{ prefix: 'notes', state: 'conflict', conflicts: ['deploy.md'] }],
  });
  mac.folderCompare.mockResolvedValue({ mine: { text: 'a' }, library: { text: 'b' } });
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  const fallback = state.cloud.library.getMockImplementation();
  state.cloud.library.mockImplementation(async (network, route, request) => {
    if (route === 'GET current') return { ok: true, value: { n: 1 } };
    if (route === 'GET versions/:n/tree')
      return { ok: true, value: [{ path: 'read.md', kind: 'doc', oid: 'a', size: 1 }] };
    if (route === 'GET versions/:n/file') return { ok: true, value: { text: 'a' } };
    return fallback?.(network, route, request);
  });
  await render();
  expect(document.querySelector('.lib-node[aria-current]')?.textContent).toBe('read.md');
  expect(document.querySelector('[data-sliding-fill]')).toBeNull();
  await click('deploy.md');
  expect(document.querySelector('[data-sliding-fill]')).not.toBeNull();
});

it('puts a published file in conflict under its folder once and compares both sides from its name', async () => {
  const prefix = 'team/runbooks';
  const path = `${prefix}/deploy.md`;
  collections = [
    { id: 'c', name: 'Team', paths: [prefix], agentRoles: [], people: [], spaces: [] },
  ];
  const mac = fakeLibrary({
    folders: [{ prefix, state: 'conflict', conflicts: ['deploy.md'] }],
  });
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  const fallback = state.cloud.library.getMockImplementation();
  state.cloud.library.mockImplementation(async (network, route, request) => {
    if (route === 'GET current') return { ok: true, value: { n: 1 } };
    if (route === 'GET versions/:n/tree')
      return { ok: true, value: [{ path, kind: 'doc', oid: 'a'.repeat(64), size: 14 }] };
    if (route === 'GET versions/:n/file') return { ok: true, value: { text: 'Deploy safely.' } };
    return fallback?.(network, route, request);
  });
  mac.folderCompare.mockResolvedValue({
    mine: { text: 'Deploy quickly.' },
    library: { text: 'Deploy safely.' },
  });
  await render();
  const actions = [...document.querySelectorAll('.lib-tree button')];
  expect(actions.filter((button) => button.textContent === 'deploy.md')).toHaveLength(1);
  expect(mac.folderCompare).not.toHaveBeenCalled();
  await click('deploy.md');
  expect(mac.folderCompare).toHaveBeenCalledWith({ network: 'network', prefix, path: 'deploy.md' });
  expect(document.querySelector('.lib-conflict-row button[aria-current="true"]')?.textContent).toBe(
    'deploy.md',
  );
  const lines = (kind: string) =>
    document.querySelector(`.lib-diff [data-kind="${kind}"]`)?.textContent;
  expect(lines('del')).toContain('Deploy quickly.');
  expect(lines('add')).toContain('Deploy safely.');
  await click('Use Library');
  expect(mac.resolveFolder).toHaveBeenCalledWith({
    network: 'network',
    prefix,
    path: 'deploy.md',
    choice: 'library',
  });
});

it.each([
  [{ mine: { text: 'echo old' }, library: null }, 'Delete Docs/.husky/pre-commit'],
  [{ mine: null, library: { text: 'echo new' } }, 'Add Docs/.husky/pre-commit'],
  [{ withheld: 'secret' } as const, 'It holds a password or key.'],
  [{ withheld: 'too_large' } as const, 'Files can be up to 1 MB.'],
])('compares a file the Library has no entry for: %o', async (sides, words) => {
  const mac = fakeLibrary({
    folders: [{ prefix: 'Docs', state: 'conflict', conflicts: ['.husky/pre-commit'] }],
  });
  mac.folderCompare.mockResolvedValue(sides);
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  const path = 'Docs/other.md';
  const fallback = state.cloud.library.getMockImplementation();
  state.cloud.library.mockImplementation(async (network, route, request) => {
    if (route === 'GET current') return { ok: true, value: { n: 1 } };
    if (route === 'GET versions/:n/tree')
      return { ok: true, value: [{ path, kind: 'doc', oid: 'a'.repeat(64), size: 1 }] };
    return fallback?.(network, route, request);
  });
  await render();
  await click('pre-commit');
  // Only what is being read is marked in the tree.
  expect(document.querySelectorAll('.lib-tree [aria-current="true"]')).toHaveLength(1);
  expect(document.querySelector('.lib-reader')?.textContent).toContain(words);
});

it('stays in the folder browser and says in words why the folder was refused', async () => {
  const mac = fakeLibrary();
  mac.folder.mockRejectedValue(new ChannelClosed('not_found'));
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  await render();
  await add('Folder on Mac…');
  await click('Choose on Mac (mac)');
  expect(document.querySelector('[role=dialog] [role=alert]')?.textContent).toBe(
    'No longer available.',
  );
});

it.each(['the folder', 'a refusal'])(
  'drops %s that comes after its picker was closed',
  async (what) => {
    const mac = fakeLibrary();
    const desk = fakeLibrary();
    const late = Promise.withResolvers<FolderPreview>();
    mac.folder.mockReturnValue(late.promise);
    state.library.set('desk', desk).set('mac', mac);
    await render();
    await add('Folder on Mac…');
    await click('Choose on Mac (mac)');
    await pressEscape();
    expect(dialog()).toBeNull();
    await add('Folder on Desk…');
    await act(async () => {
      if (what === 'the folder') late.resolve(preview);
      else late.reject(new ChannelClosed('not_found'));
    });
    expect(document.querySelector('[role=alert]')).toBeNull();
    await click('Choose on Desk (desk)');
    expect(dialog()).toBe('Add notes from Desk');
    await click('Add to Library');
    expect(desk.connect).toHaveBeenCalledOnce();
    expect(mac.connect).not.toHaveBeenCalled();
  },
);

it('a picker that is closed leaves the refusal of another job to be read', async () => {
  const desk = fakeLibrary({ imports: [{ id: 'i', name: 'plans' }] });
  const late = Promise.withResolvers<FolderPreview>();
  desk.folder.mockReturnValue(late.promise);
  state.library.set('desk', desk).set('mac', fakeLibrary());
  await render();
  await add('plans');
  await add('Folder on Mac…');
  await pressEscape();
  await act(async () => late.reject(new ChannelClosed('not_found')));
  expect(document.querySelector('[role=alert]')?.textContent).toContain('No longer available.');
});

it('a picker whose own job is over drops nothing of the job after it', async () => {
  const desk = fakeLibrary({ imports: [{ id: 'i', name: 'plans' }] });
  const mac = fakeLibrary();
  const late = Promise.withResolvers<FolderPreview>();
  mac.folder.mockRejectedValue(new ChannelClosed('not_found'));
  desk.folder.mockReturnValue(late.promise);
  state.library.set('desk', desk).set('mac', mac);
  await render();
  await add('Folder on Mac…');
  await click('Choose on Mac (mac)');
  await add('plans');
  await pressEscape();
  await act(async () => late.reject(new ChannelClosed('not_found')));
  expect(document.querySelector('[role=alert]')?.textContent).toContain('No longer available.');
});

it('a folder can be chosen once the job before it is done, and until then the button says so', async () => {
  const desk = fakeLibrary({ imports: [{ id: 'i', name: 'plans' }] });
  const mac = fakeLibrary();
  const late = Promise.withResolvers<FolderPreview>();
  desk.folder.mockReturnValue(late.promise);
  state.library.set('desk', desk).set('mac', mac);
  await render();
  await add('plans');
  await add('Folder on Mac…');
  expect(document.querySelector('[data-busy]')).not.toBeNull();
  await act(async () => late.reject(new ChannelClosed('not_found')));
  expect(document.querySelector('[data-busy]')).toBeNull();
  await click('Choose on Mac (mac)');
  expect(mac.folder).toHaveBeenCalledOnce();
});

it.each(['page', 'network'])(
  'drops a folder whose preview comes after the person went to another %s',
  async (what) => {
    const desk = fakeLibrary({ imports: [{ id: 'i', name: 'plans' }] });
    const late = Promise.withResolvers<FolderPreview>();
    desk.folder.mockReturnValue(late.promise);
    state.library.set('desk', desk).set('mac', fakeLibrary());
    const again = await render();
    await add('plans');
    if (what === 'network') state.network = 'other';
    await again(what === 'page' ? 'machines' : undefined);
    await act(async () => late.resolve(preview));
    expect(dialog()).toBeNull();
  },
);

it('the next picker works while the answer to a closed one is still out', async () => {
  const mac = fakeLibrary();
  const desk = fakeLibrary();
  mac.folder.mockReturnValue(new Promise(() => {}));
  state.library.set('desk', desk).set('mac', mac);
  await render();
  await add('Folder on Mac…');
  await click('Choose on Mac (mac)');
  await pressEscape();
  await add('Folder on Desk…');
  await click('Choose on Desk (desk)');
  expect(dialog()).toBe('Add notes from Desk');
});

it('reuses the matching collection when a previous connection did not finish', async () => {
  collections = [
    { id: 'c', name: 'notes', paths: ['notes'], agentRoles: [], people: [], spaces: [] },
  ];
  const mac = fakeLibrary();
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  await render();
  await add('Folder on Mac…');
  await click('Choose on Mac (mac)');
  expect(dialog()).toBe('Add notes from Mac');
  await click('Add to Library');
  expect(mac.connect).toHaveBeenCalledWith({ network: 'network', token: 't', collection: 'c' });
});

it('looks whether the folder was added when the answer is lost', async () => {
  const mac = fakeLibrary();
  mac.connect.mockImplementation(async () => {
    mac.status.mockResolvedValue({
      folders: [{ prefix: 'notes', state: 'connected', conflicts: [] }],
      imports: [],
      roles: [],
      unsent: 0,
      refused: [],
    });
    throw new Unanswered('timeout');
  });
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  await render();
  await add('Folder on Mac…');
  await click('Choose on Mac (mac)');
  await click('Add to Library');
  expect(dialog()).toBeNull();
  expect(document.querySelector('[role=alert]')).toBeNull();
});

it('shows this computer’s own refusal as it is', async () => {
  state.here = 'desk';
  const desk = fakeLibrary({
    folders: [{ prefix: 'notes', state: 'connected', conflicts: [] }],
  });
  desk.connect.mockRejectedValue(new Error('Preview changed.'));
  state.library.set('mac', fakeLibrary());
  await render(desk);
  await add('Folder…');
  await click('Add to Library');
  expect(document.querySelector('[role=dialog] [role=alert]')?.textContent).toBe(
    'Preview changed.',
  );
});

it('says that it failed when the folder is not there after a lost answer', async () => {
  const mac = fakeLibrary();
  mac.connect.mockRejectedValue(new Unanswered('timeout'));
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  await render();
  await add('Folder on Mac…');
  await click('Choose on Mac (mac)');
  await click('Add to Library');
  expect(document.querySelector('[role=dialog] [role=alert]')?.textContent).toBe(
    'No answer. Try again.',
  );
});

it('says that the machine refused, also when a folder of that name is connected there', async () => {
  const mac = fakeLibrary({ folders: [{ prefix: 'notes', state: 'connected', conflicts: [] }] });
  mac.connect.mockRejectedValue(new ChannelClosed('expired'));
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  await render();
  await add('Folder on Mac…');
  await click('Choose on Mac (mac)');
  await click('Add to Library');
  expect(document.querySelector('[role=dialog] [role=alert]')?.textContent).toBeTruthy();
});

it('offers no folder of a machine that is off, and asks it nothing', async () => {
  state.online = false;
  const mac = fakeLibrary(missing);
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  await render();
  expect(menu.filter((one) => one.disabled).map((one) => one.label)).toEqual([
    'Folder on Desk…',
    'Folder on Mac…',
  ]);
  expect(mac.status).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain('Docs');
});

it('shows the folders of one machine while another does not answer', async () => {
  const desk = fakeLibrary();
  desk.status.mockReturnValue(new Promise(() => {}));
  state.library.set('desk', desk).set('mac', fakeLibrary(missing));
  await render();
  expect(document.body.textContent).toContain('Docs');
});

it('keeps known folders visible but disables their actions when the machine goes offline', async () => {
  state.library.set('desk', fakeLibrary()).set('mac', fakeLibrary(missing));
  const again = await render();
  expect(document.body.textContent).toContain('Docs');
  state.online = false;
  await again();
  expect(document.body.textContent).toContain('Docs');
  expect(document.querySelector('button[aria-label="Locate"]')).toHaveProperty('disabled', true);
  expect(document.querySelector('button[aria-label="Disconnect"]')).toHaveProperty(
    'disabled',
    true,
  );
});

it('keeps the newest answer when an older one comes late', async () => {
  const mac = fakeLibrary();
  let late: (status: LocalStatus) => void = () => {};
  const nothing = { folders: [], imports: [], roles: [], unsent: 0, refused: [] };
  mac.status.mockReturnValueOnce(
    new Promise((resolve) => {
      late = resolve;
    }),
  );
  state.library.set('desk', fakeLibrary()).set('mac', mac);
  await render();
  await act(async () => window.dispatchEvent(new Event('conduit-library-updated')));
  expect(mac.status).toHaveBeenCalledTimes(2);
  await act(async () => late({ ...nothing, ...missing }));
  expect(document.body.textContent).not.toContain('Docs');
});

const row = (machine: string, over: Partial<AppliedState> = {}): AppliedState => ({
  machine,
  harness: 'claude',
  version: 3,
  state: 'up_to_date',
  ...over,
});
const plan = {
  token: 'plan',
  files: [{ path: 'CLAUDE.md', harness: 'claude' as const, before: 'old', after: 'new' }],
  conflicts: [],
  interrupted: [],
};
const donePlan = { ...plan, token: 'next', files: [] };
const conflicted = {
  ...plan,
  files: [],
  conflicts: [{ harness: 'claude' as const, path: 'CLAUDE.md', reason: 'conflict' }],
};
const sync = (name: string) =>
  document.querySelector<HTMLButtonElement>(`[role=switch][aria-label^="Sync ${name}"]`);
const alert = () => document.querySelector('[role=dialog] [role=alert]')?.textContent;
async function machinesPage(over: (mac: ReturnType<typeof fakeLibrary>) => void) {
  const mac = fakeLibrary();
  const desk = fakeLibrary();
  over(mac);
  state.library.set('desk', desk).set('mac', mac);
  await render(undefined, 'machines');
  return { mac, desk };
}

it('turns sync on for another machine after its preview', async () => {
  const { mac, desk } = await machinesPage((mac) => mac.preview.mockResolvedValue(plan));
  await click('Sync Mac');
  expect(mac.preview).toHaveBeenCalledWith({ network: 'network', choices: [] });
  expect(dialog()).toBe('Preview on Mac');
  await click('Confirm');
  expect(mac.confirm).toHaveBeenCalledWith({ network: 'network', token: 'plan', choices: [] });
  expect(dialog()).toBeNull();
  expect(desk.preview).not.toHaveBeenCalled();
});

it('turns sync off on the machine that was asked for', async () => {
  applied = [
    row('desk'),
    row('desk', { harness: 'codex' }),
    row('mac'),
    row('mac', { harness: 'codex', version: null }),
  ];
  const { mac, desk } = await machinesPage(() => {});
  await click('Sync Mac');
  expect(dialog()).toBe('Turn off sync on Mac');
  expect(document.querySelector('[role=dialog]')?.textContent).not.toContain('Codex');
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
      .find((one) => one.textContent === 'Claude Code')
      ?.click(),
  );
  expect(mac.off).toHaveBeenCalledWith({ network: 'network', harness: 'claude' });
  expect(desk.off).not.toHaveBeenCalled();
});

it('settles a conflict on another machine there', async () => {
  applied = [row('mac', { state: 'conflict' })];
  const { mac } = await machinesPage((mac) => {
    mac.preview.mockResolvedValue(conflicted);
    mac.compare.mockResolvedValue({ token: 'c', mine: 'a', library: 'b' });
  });
  await click('Review');
  expect(document.querySelector('.lib-pair')?.textContent).toContain('Mac');
  await click('Keep mine');
  expect(mac.resolve).toHaveBeenCalledWith({
    network: 'network',
    token: 'c',
    decision: { path: 'CLAUDE.md', harness: 'claude', choice: 'mine' },
  });
  expect(dialog()).toBeNull();
});

it('leaves the sync of someone else’s machine, and of one that is off, alone', async () => {
  applied = [row('sams'), row('mac', { state: 'waiting' })];
  state.online = false;
  const { mac } = await machinesPage(() => {});
  expect(sync('Sams')?.disabled).toBe(true);
  expect(sync('Mac')?.disabled).toBe(true);
  expect(sync('Mac')?.closest('[title]')?.getAttribute('title')).toBe('Offline');
  await act(async () => sync('Mac')?.click());
  expect(mac.preview).not.toHaveBeenCalled();
});

it('takes a confirmation as done when the answer is lost and the files are written', async () => {
  await machinesPage((mac) => {
    mac.preview.mockResolvedValueOnce(plan).mockResolvedValue(donePlan);
    mac.confirm.mockRejectedValue(new ChannelClosed('timeout'));
  });
  await click('Sync Mac');
  await click('Confirm');
  expect(dialog()).toBeNull();
});

it('shows this computer’s own refusal of a confirmation, even with nothing left to write', async () => {
  state.here = 'desk';
  const desk = fakeLibrary();
  desk.preview.mockResolvedValueOnce(plan).mockResolvedValue(donePlan);
  desk.confirm.mockRejectedValue(new Error('Preview changed.'));
  state.library.set('mac', fakeLibrary());
  await render(desk, 'machines');
  await click('Sync Desk');
  expect(dialog()).toBe('Preview');
  await click('Confirm');
  expect(alert()).toBe('Preview changed.');
});

it('shows the preview anew when the answer is lost and nothing was written', async () => {
  const { mac } = await machinesPage((mac) => {
    mac.preview.mockResolvedValueOnce(plan).mockResolvedValue({ ...plan, token: 'next' });
    mac.confirm.mockRejectedValueOnce(new ChannelClosed('timeout'));
  });
  await click('Sync Mac');
  await click('Confirm');
  expect(alert()).toBe('No answer. Try again.');
  await click('Confirm');
  expect(mac.confirm).toHaveBeenLastCalledWith({ network: 'network', token: 'next', choices: [] });
});

it('doesn’t take an empty preview for done while sync is still off', async () => {
  await machinesPage((mac) => {
    mac.preview.mockResolvedValue(donePlan);
    mac.confirm.mockRejectedValue(new ChannelClosed('timeout'));
  });
  await click('Sync Mac');
  await click('Confirm');
  expect(alert()).toBe('No answer. Try again.');
});

it('takes a conflict as settled when the answer is lost and it is gone', async () => {
  applied = [row('mac', { state: 'conflict' })];
  await machinesPage((mac) => {
    mac.preview.mockResolvedValueOnce(conflicted).mockResolvedValue(donePlan);
    mac.compare.mockResolvedValue({ token: 'c', mine: 'a', library: 'b' });
    mac.resolve.mockRejectedValue(new ChannelClosed('timeout'));
  });
  await click('Review');
  await click('Keep mine');
  expect(dialog()).toBeNull();
});

it('compares anew when a conflict is still there after a lost answer', async () => {
  applied = [row('mac', { state: 'conflict' })];
  const { mac } = await machinesPage((mac) => {
    mac.preview.mockResolvedValue(conflicted);
    mac.compare
      .mockResolvedValueOnce({ token: 'c', mine: 'a', library: 'b' })
      .mockResolvedValue({ token: 'd', mine: 'a', library: 'b' });
    mac.resolve.mockRejectedValueOnce(new ChannelClosed('timeout'));
  });
  await click('Review');
  await click('Keep mine');
  expect(alert()).toBe('No answer. Try again.');
  await click('Use Library');
  expect(mac.resolve.mock.lastCall?.[0]).toMatchObject({ token: 'd' });
});

const stopped = { ...plan, files: [], interrupted: ['claude' as const] };
it('takes a discard as done when the answer is lost and nothing is interrupted any more', async () => {
  const { mac } = await machinesPage((mac) => {
    mac.preview.mockResolvedValueOnce(stopped).mockResolvedValue(donePlan);
    mac.discard.mockRejectedValue(new ChannelClosed('timeout'));
  });
  await click('Sync Mac');
  await click('Discard');
  expect(mac.discard).toHaveBeenCalledOnce();
  expect(dialog()).toBeNull();
});

it('shows the preview anew when a discard was lost on the way', async () => {
  const { mac } = await machinesPage((mac) => {
    mac.preview
      .mockResolvedValueOnce(stopped)
      .mockResolvedValue({ ...stopped, token: 'next', files: plan.files });
    mac.discard.mockRejectedValueOnce(new ChannelClosed('timeout'));
  });
  await click('Sync Mac');
  await click('Discard');
  expect(alert()).toBe('No answer. Try again.');
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('CLAUDE.md');
  await click('Discard');
  expect(mac.discard).toHaveBeenCalledTimes(2);
  expect(dialog()).toBeNull();
});

it('says in the name of a switch why it cannot be pressed', async () => {
  applied = [row('desk'), row('mac')];
  state.online = false;
  await machinesPage(() => {});
  const names = [...document.querySelectorAll('[role=switch]')].map((one) =>
    one.getAttribute('aria-label'),
  );
  const reasons = [...document.querySelectorAll('[role=switch]')].map((one) =>
    one.parentElement?.getAttribute('title'),
  );
  expect(names[1]).toBe(`Sync Mac: ${reasons[1]}`);
  expect(reasons[1]).toBe('Offline');
});

it('names the machine where two offer a folder of the same name', async () => {
  const offer = (...names: string[]) =>
    fakeLibrary({ imports: names.map((name, i) => ({ id: `${i}`, name })) as never });
  state.here = 'desk';
  state.library.set('mac', offer('notes', 'plans'));
  await render(offer('notes'));
  const offered = [...document.querySelectorAll('button')]
    .map((one) => one.textContent)
    .filter((text) => text?.startsWith('Add '));
  expect(offered).toEqual([
    'Add notes to Library',
    'Add notes from Mac to Library',
    'Add plans to Library',
  ]);
});

it('keeps Tab inside the folder browser of another machine', async () => {
  state.library.set('desk', fakeLibrary()).set('mac', fakeLibrary());
  await render();
  await add('Folder on Mac…');
  const only = document.querySelector<HTMLButtonElement>('[role=dialog] button');
  only?.focus();
  const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  await act(async () => only?.dispatchEvent(tab));
  expect(tab.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(only);
});

it('the question which sync to turn off is over once there is none, and doesn’t come back', async () => {
  applied = [row('desk'), row('mac')];
  const { mac } = await machinesPage(() => {});
  await click('Sync Mac');
  mac.off.mockImplementation(async () => {
    applied = [row('desk'), row('mac', { version: null })];
    throw new Unanswered('timeout');
  });
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
      .find((one) => one.textContent === 'Claude Code')
      ?.click(),
  );
  expect(dialog()).toBeNull();
  applied = [row('desk'), row('mac')];
  await act(async () => window.dispatchEvent(new Event('conduit-library-updated')));
  expect(document.querySelector('[aria-label="Sync Mac"]')?.getAttribute('aria-checked')).toBe(
    'true',
  );
  expect(dialog()).toBeNull();
});
