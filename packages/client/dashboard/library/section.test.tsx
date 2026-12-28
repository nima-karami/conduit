// @vitest-environment jsdom
import '../../components/loading-dom.testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { untilSaid } from '../../loading/said.testing';
import { loadEverything } from '../../on-demand';
import type { Place } from '../../shell/seams';
import {
  type BrowserReview,
  type FolderPreview,
  LibraryBridge,
  type LibraryMachine,
} from './machine';
import { librarySection } from './section';

const state = vi.hoisted(() => ({
  person: 'owner',
  machineOwner: 'owner',
  cloud: { library: vi.fn(), call: vi.fn() },
  /** False after the window came up without the Cloud. */
  listed: true,
  /** The network store's own view of the Cloud, and whoever follows it. */
  away: false,
  /** Signed in, and the directory is still on its way. */
  loading: false,
  signedOut: false,
  followers: new Set<() => void>(),
}));
vi.mock('../../shell/seams', async () => ({
  NavigationContext: (await import('react')).createContext(null),
  NetworkStoreContext: (await import('react')).createContext(null),
  useNetworkStore: () => store,
  useDirectory: () =>
    state.listed
      ? {
          me: state.person,
          revision: 1,
          networks: [{ id: 'network', owner: 'owner' }],
          machines: [{ id: 'desktop', owner: state.machineOwner, name: 'Office' }],
          people: [],
          spaces: [],
          sessions: [],
          connections: [],
        }
      : null,
}));
const store = {
  thisMachine: 'desktop',
  cloud: state.cloud,
  status: () => {
    if (state.signedOut) return 'signed-out';
    if (state.loading) return 'loading';
    return state.listed && !state.away ? 'online' : 'offline';
  },
  subscribe: (follow: () => void) => {
    state.followers.add(follow);
    return () => state.followers.delete(follow);
  },
  retry: vi.fn(),
};
function Frame({ page }: { page?: 'machines' | 'friction' | 'history' }) {
  const place: Place = { view: 'dashboard', section: 'library', page };
  const { header, content } = librarySection.useView(place);
  return (
    <>
      <button onClick={() => header.search?.change('filter')}>Filter</button>
      <span>{header.search?.text}</span>
      {header.add &&
        'menu' in header.add &&
        header.add.menu.map((entry) => (
          <button key={entry.label} onClick={() => entry.onClick?.()}>
            {entry.label}
          </button>
        ))}
      {header.menu?.map((entry) => (
        <button key={entry.label} onClick={() => entry.onClick?.()}>
          {entry.label}
        </button>
      ))}
      {content}
    </>
  );
}
let cleanup = () => {};
// As Desktop does before it first paints.
beforeAll(async () => {
  await loadEverything();
  // Loaded when first needed, which the first test would otherwise wait for.
  await import('./saved');
});
afterEach(async () => {
  await act(async () => cleanup());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  state.person = 'owner';
  state.machineOwner = 'owner';
  state.listed = true;
});
function mount(target?: BrowserReview) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.cloud.call.mockResolvedValue({ ok: true, value: [] });
  state.cloud.library.mockImplementation(async (_, route) => ({
    ok: true,
    value:
      route === 'GET current'
        ? null
        : route === 'GET changes/:id'
          ? { digest: 'updated' }
          : route === 'GET friction'
            ? { entries: [], more: false }
            : [],
  }));
  const status = vi.fn(async () => ({
    folders: [{ prefix: 'Docs', state: 'connected' as const, conflicts: [], parts: [] }],
    imports: [],
    roles: [],
    unsent: 0,
    refused: [],
  }));
  const folder = vi.fn<LibraryMachine['folder']>(),
    disconnect = vi.fn();
  const machine: LibraryMachine = {
    status,
    folder,
    disconnect,
    connect: vi.fn(),
    locate: vi.fn(),
    resolveFolder: vi.fn(),
    folderCompare: vi.fn(),
    preview: vi.fn(),
    confirm: vi.fn(),
    compare: vi.fn(),
    resolve: vi.fn(),
    off: vi.fn(),
    discard: vi.fn(),
  };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    root.unmount();
    host.remove();
  };
  const bridge = { machine, target };
  const render = async (page?: 'machines' | 'friction' | 'history') =>
    act(async () =>
      root.render(
        <LibraryBridge.Provider value={bridge}>
          <Frame page={page} />
        </LibraryBridge.Provider>,
      ),
    );
  const click = async (name: string) =>
    act(async () => {
      const button = [...document.querySelectorAll('button')].find(
        (b) => b.textContent === name || b.getAttribute('aria-label') === name,
      );
      if (!button) throw Error('Missing ' + name);
      button.click();
    });
  return { render, click, folder, status, disconnect, host };
}
it('rejects a browser review link after the digest changes', async () => {
  const { render, host } = mount({
    network: 'network',
    action: 'approve',
    id: 'change',
    digest: 'shown',
  });
  await render();
  expect(host.textContent).toContain('The change has been updated');
});
it('clears search and the draft and ignores a folder preview after a person switch', async () => {
  const { render, click, folder, host } = mount();
  let finish: (v: FolderPreview) => void = () => {};
  folder.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await click('Filter');
  await click('New file');
  expect(document.querySelector('[aria-label="Content"]')).toBeTruthy();
  await click('Folder…');
  expect(folder).toHaveBeenCalledOnce();
  state.person = 'other';
  await render();
  await act(async () =>
    finish({
      token: 't',
      name: 'Old folder',
      collection: { id: 'old', name: 'Old folder', paths: ['Old folder'] },
      files: [],
      excluded: [],
      total: 0,
      agentRoles: [],
    }),
  );
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(host.textContent).not.toContain('filter');
});
it('counts one skill as one', async () => {
  const { render, click, folder } = mount();
  folder.mockResolvedValue({
    token: 't',
    name: 'Team docs',
    collection: { id: 'team', name: 'Team docs', paths: ['Team docs'] },
    files: ['Team docs/review/SKILL.md', 'Team docs/AGENTS.md', 'Team docs/a.md', 'Team docs/b.md'],
    excluded: [],
    total: 1,
    agentRoles: [],
  });
  await render();
  await click('Folder…');
  const counts = document.querySelector('[role=dialog] summary')?.textContent;
  expect(counts).toContain('1 skill');
  expect(counts).not.toContain('1 skills');
  expect(counts).toContain('1 instruction file');
  expect(counts).not.toContain('1 instruction files');
  expect(counts).toContain('2 notes');
});
it('shows a file without the front matter that only describes it', async () => {
  const s = await offlineLibrary();
  const bare = state.cloud.library.getMockImplementation();
  state.cloud.library.mockImplementation(async (network, route) =>
    route === 'GET versions/:n/file'
      ? { ok: true, value: { text: '---\nname: code-review\n---\n# Review\n\nRead the diff.' } }
      : bare?.(network, route),
  );
  await s.render();
  const prose = s.host.querySelector('.lib-prose')?.textContent;
  expect(prose).toContain('Read the diff.');
  expect(prose).not.toContain('name: code-review');
  expect(prose).not.toContain('---');
});
it('lists no Spaces heading where there is no space to pick', async () => {
  const s = await offlineLibrary();
  await s.render();
  await s.click('Edit access');
  const dialog = document.querySelector('[role=dialog]');
  expect(dialog?.textContent).toContain('Agent roles');
  expect(dialog?.textContent).not.toContain('Spaces');
});
it('offers to erase from the History header, not under its rows', async () => {
  const { render, host } = mount();
  await render('history');
  expect(host.querySelector('.lib-list [aria-label="Erase from history"]')).toBeNull();
  expect(
    [...host.querySelectorAll('button')].some((b) => b.textContent === 'Erase from history…'),
  ).toBe(true);
});
it('uploads through the app’s own button', async () => {
  const { render, click } = mount();
  await render();
  await click('Upload');
  const dialog = () => document.querySelector('[role="dialog"]');
  expect(dialog()?.querySelector<HTMLInputElement>('input[type="file"]')?.hidden).toBe(true);
  expect(dialog()?.textContent).toContain('Choose file');
});
it('calls settings only on a machine owned by this person', async () => {
  state.machineOwner = 'other';
  const { render, status, host } = mount();
  await render('machines');
  expect(status).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain('Office');
  await render('friction');
  expect(state.cloud.library).toHaveBeenCalledWith('network', 'GET friction', expect.anything());
});
it('disconnects only on confirmation', async () => {
  const { render, click, disconnect } = mount();
  await render();
  await click('Disconnect');
  expect(disconnect).not.toHaveBeenCalled();
  const submit = [...document.querySelectorAll('[role=dialog] button')].find(
    (b) => b.textContent === 'Disconnect',
  );
  await act(async () => {
    if (submit instanceof HTMLButtonElement) submit.click();
  });
  expect(disconnect).toHaveBeenCalledWith({ network: 'network', prefix: 'Docs' });
});

const entry = { path: 'Notes/a.md', oid: 'a', size: 4, kind: 'doc' as const };
const notes = {
  id: 'c',
  name: 'Notes',
  paths: ['Notes'],
  agentRoles: ['writer'],
  spaces: [],
  people: [],
};
/** The Cloud and this machine's copy of it, each of which can go. */
async function offlineLibrary(kind: 'desktop' | 'browser' = 'desktop') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const at = { cloud: true, copy: true };
  state.cloud.call.mockImplementation(async () =>
    at.cloud ? { ok: true, value: [] } : { ok: false, error: 'cloud_unreachable' },
  );
  state.cloud.library.mockImplementation(async (_, route) => {
    if (!at.cloud) return { ok: false, error: 'cloud_unreachable' };
    const values: Record<string, unknown> = {
      'GET current': { n: 2 },
      'GET collections': [notes],
      'GET versions/:n/tree': [entry],
      'GET versions/:n/file': { text: 'From the Cloud' },
    };
    return { ok: true, value: values[route] ?? [] };
  });
  const updated = Date.now() - 5 * 60_000;
  const copy = {
    copy: vi.fn(async () =>
      at.copy
        ? {
            network: 'network',
            person: 'owner',
            networks: [{ id: 'network', name: 'Mine', owner: 'owner' }],
            updated,
            head: {
              n: 2,
              parent: 1,
              at: updated,
              author: { kind: 'person' as const, id: 'owner' },
              approvedBy: 'owner',
              note: '',
              commit: 'a'.repeat(64),
            },
            collections: [notes],
            entries: [entry],
          }
        : null,
    ),
    copyFile: vi.fn(async () => ({ text: 'From this machine' })),
  };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    root.unmount();
    host.remove();
  };
  const bridge = kind === 'desktop' ? { copy } : {};
  const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  const render = async () => {
    await act(async () =>
      root.render(
        <LibraryBridge.Provider value={bridge}>
          <Frame />
        </LibraryBridge.Provider>,
      ),
    );
    await settle();
  };
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label') === name || b.textContent === name,
    );
  const click = async (name: string) => {
    const found = button(name);
    if (!found) throw Error('Missing ' + name);
    await act(async () => found.click());
    await settle();
  };
  /** As a save elsewhere in the Library does, so it is read again. */
  const readAgain = async () => {
    await act(async () => void window.dispatchEvent(new Event('conduit-library-updated')));
    await settle();
  };
  return { at, copy, host, render, click, button, readAgain, settle };
}
it('shows the saved copy, read only, while the Cloud cannot be reached', async () => {
  const s = await offlineLibrary();
  s.at.cloud = false;
  await s.render();
  expect(s.host.textContent).toContain('From this machine');
  expect(s.host.textContent).toContain('Last updated 5 mins ago');
  for (const name of ['Edit', 'Edit access', 'Erase from history', 'New file', 'Upload'])
    expect(s.button(name), name).toBeUndefined();
  await s.click('Retry');
  expect(store.retry).toHaveBeenCalled();
  expect(s.host.textContent).toContain('Last updated 5 mins ago');
  expect(s.host.querySelector('[role=alert]')).toBeNull();
});
it('goes back to the live Library with the draft and its text, and sends it then', async () => {
  const s = await offlineLibrary();
  await s.render();
  expect(s.host.textContent).toContain('From the Cloud');
  expect(s.copy.copy).not.toHaveBeenCalled();
  await s.click('Edit');
  const field = () => document.querySelector<HTMLTextAreaElement>('[aria-label="Content"]');
  const typed = 'Typed by the person';
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    set?.call(field(), typed);
    field()?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  s.at.cloud = false;
  await s.readAgain();
  expect(s.host.textContent).toContain('Last updated');
  expect(field()?.value).toBe(typed);
  expect(field()?.readOnly).toBe(false);
  expect(s.button('Propose')).toBeUndefined();
  s.at.cloud = true;
  await s.click('Retry');
  expect(s.host.textContent).not.toContain('Last updated');
  expect(field()?.value).toBe(typed);
  expect(s.button('Propose')).toBeDefined();
});
it('fails as it always did once the copy is too old, and recovers with Retry', async () => {
  const s = await offlineLibrary();
  s.at.cloud = false;
  await s.render();
  s.at.copy = false;
  await s.readAgain();
  expect(s.host.textContent).not.toContain('From this machine');
  expect(s.host.textContent).not.toContain('Last updated');
  expect(s.host.querySelector('[role=alert]')?.textContent).toBe('Offline');
  s.at.cloud = true;
  await s.click('Retry');
  expect(s.host.textContent).toContain('From the Cloud');
});
it('reads again as soon as the Cloud is lost, and as soon as it is back', async () => {
  onTestFinished(() => {
    state.away = false;
  });
  const s = await offlineLibrary();
  await s.render();
  const lose = async (away: boolean) => {
    s.at.cloud = !away;
    state.away = away;
    await act(async () => {
      for (const follow of state.followers) follow();
    });
    await s.settle();
  };
  await lose(true);
  expect(s.host.textContent).toContain('Last updated');
  await lose(false);
  expect(s.host.textContent).not.toContain('Last updated');
});
it('does not offer the folders of a signed-out machine while the directory is on its way', async () => {
  onTestFinished(() => {
    state.loading = false;
  });
  state.listed = false;
  state.loading = true;
  const s = await offlineLibrary();
  await import('./local-folders');
  await s.render();
  await s.settle();
  expect(s.host.querySelector('.settings')).toBeNull();
  expect(s.host.querySelector('[aria-busy="true"] .still-water__under')).not.toBeNull();
  await untilSaid('Loading…');
});
it('has no copy in a browser', async () => {
  const s = await offlineLibrary('browser');
  s.at.cloud = false;
  await s.render();
  expect(s.host.querySelector('[role=alert]')?.textContent).toBe('Offline');
  expect(s.button('Retry')).toBeDefined();
});
it('opens the copy also when the window came up without the Cloud', async () => {
  const s = await offlineLibrary();
  s.at.cloud = false;
  state.listed = false;
  await s.render();
  expect(s.host.textContent).toContain('From this machine');
  expect(s.host.textContent).toContain('Last updated');
  // The copy names no people, so only its agent roles are there to list.
  expect(s.host.querySelector('.lib-access')?.textContent).toBe('Accesswriter');
});
/** Two files, the second one chosen, in a window that came up without the Cloud. */
async function chosenOffline() {
  const s = await offlineLibrary();
  const second = { ...entry, path: 'Notes/b.md', oid: 'b' };
  const live = state.cloud.library.getMockImplementation();
  state.cloud.library.mockImplementation(async (network, route) =>
    route === 'GET versions/:n/tree' && s.at.cloud
      ? { ok: true, value: [entry, second] }
      : live?.(network, route),
  );
  const answered = await s.copy.copy();
  const both = answered && { ...answered, entries: [entry, second] };
  s.copy.copy.mockImplementation(async () => (s.at.copy ? both : null));
  s.at.cloud = false;
  state.listed = false;
  await s.render();
  const current = () => s.host.querySelector('.lib-leaf[aria-current]')?.textContent;
  expect(current()).toBe('a.md');
  await s.click('b.md');
  expect(current()).toBe('b.md');
  const follow = async () => {
    await act(async () => {
      for (const changed of state.followers) changed();
    });
    await s.settle();
  };
  return { ...s, both, current, follow };
}
it('keeps the chosen file while the network is away for a moment, and when it is live again', async () => {
  onTestFinished(() => {
    state.loading = false;
  });
  const s = await chosenOffline();
  state.loading = true;
  await s.follow();
  expect(s.current()).toBeUndefined();
  state.loading = false;
  await s.follow();
  expect(s.current()).toBe('b.md');
  s.at.cloud = true;
  state.listed = true;
  await s.follow();
  expect(s.host.textContent).not.toContain('Last updated');
  expect(s.current()).toBe('b.md');
});
it('asks anew whose copy it is after a sign-out', async () => {
  onTestFinished(() => {
    state.signedOut = false;
  });
  const s = await chosenOffline();
  state.signedOut = true;
  await s.follow();
  expect(s.host.textContent).not.toContain('b.md');
  s.copy.copy.mockClear();
  state.signedOut = false;
  s.copy.copy.mockImplementation(() => new Promise(() => {}));
  await s.follow();
  expect(s.copy.copy.mock.calls).toEqual([[{ network: undefined }]]);
  expect(s.host.textContent).not.toContain('b.md');
});
it('keeps a draft, and nothing else, when the saved copy goes too', async () => {
  const s = await offlineLibrary();
  await s.render();
  await s.click('Edit');
  const field = () => document.querySelector<HTMLTextAreaElement>('[aria-label="Content"]');
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    set?.call(field(), 'Typed by the person');
    field()?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  s.at.cloud = false;
  await s.readAgain();
  s.at.copy = false;
  await s.readAgain();
  expect(field()?.value).toBe('Typed by the person');
  expect(s.host.textContent).not.toContain('a.md');
  s.at.cloud = true;
  await s.readAgain();
  expect(field()?.value).toBe('Typed by the person');
  expect(s.button('Propose')).toBeDefined();
});
it('keeps the chosen file while the saved copy does not answer', async () => {
  const s = await chosenOffline();
  s.at.copy = false;
  await s.readAgain();
  expect(s.current()).toBeUndefined();
  s.at.copy = true;
  await s.readAgain();
  expect(s.current()).toBe('b.md');
});
it('shows another file only once the chosen one is gone', async () => {
  const s = await chosenOffline();
  await s.readAgain();
  expect(s.current()).toBe('b.md');
  s.copy.copy.mockResolvedValue(s.both && { ...s.both, entries: [entry] });
  await s.readAgain();
  expect(s.current()).toBe('a.md');
});
it('waits for the saved copy before it shows this computer’s folders alone', async () => {
  const s = await offlineLibrary();
  s.at.cloud = false;
  state.listed = false;
  await import('./local-folders');
  const answered = await s.copy.copy();
  let answer = () => {};
  s.copy.copy.mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = () => resolve(answered);
      }),
  );
  await s.render();
  await s.settle();
  expect(s.host.querySelector('.settings, .settings-library')).toBeNull();
  s.copy.copy.mockResolvedValue(answered);
  await act(async () => answer());
  await s.settle();
  expect(s.host.textContent).toContain('Last updated');
});
it('has no Access column with nothing to list and no way to edit, offline or live', async () => {
  const s = await offlineLibrary();
  const bare = state.cloud.library.getMockImplementation();
  state.cloud.library.mockImplementation(async (network, route) =>
    route === 'GET collections' && s.at.cloud ? { ok: true, value: [] } : bare?.(network, route),
  );
  const held = await s.copy.copy();
  s.copy.copy.mockResolvedValue(held && { ...held, collections: [] });
  await s.render();
  // Theirs to edit, so the column stays for the edit icon.
  expect(s.button('Edit access')).toBeDefined();
  s.at.cloud = false;
  await s.readAgain();
  expect(s.host.textContent).toContain('Last updated');
  expect(s.host.querySelector('.lib-access')).toBeNull();
});
it('has no Access column for someone who cannot edit it and has nothing to list', async () => {
  onTestFinished(() => {
    state.person = 'owner';
  });
  state.person = 'reader';
  const s = await offlineLibrary();
  const bare = state.cloud.library.getMockImplementation();
  state.cloud.library.mockImplementation(async (network, route) =>
    route === 'GET collections' ? { ok: true, value: [] } : bare?.(network, route),
  );
  await s.render();
  expect(s.host.textContent).toContain('From the Cloud');
  expect(s.host.querySelector('.lib-access')).toBeNull();
});
