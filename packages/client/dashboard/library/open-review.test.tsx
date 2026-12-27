// @vitest-environment jsdom
import '../../components/loading-dom.testing';
import { webcrypto } from 'node:crypto';
import type { Directory } from '@conduit/protocol/network/directory';
import type { LibraryChange } from '@conduit/protocol/network/library';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { loadEverything } from '../../on-demand';
import { NavigationContext, type NetworkStore, NetworkStoreContext } from '../../shell/seams';
import { createSignedOutNetwork } from '../../shell/signed-out-network';
import { reviewDigest } from './approval';
import { type FolderPreview, LibraryBridge, type LibraryMachine } from './machine';
import { librarySection } from './section';

const ME = crypto.randomUUID();
const SAM = crypto.randomUUID();
const NETWORK = crypto.randomUUID();
const HERE = crypto.randomUUID();
const PATH = 'shop/AGENTS.md';
const OLD = 'a'.repeat(64);
const NOW = 'b'.repeat(64);
const RLO = '\u202e';

const role = (permissions: string[]) => [
  { id: 'member', name: 'Member', builtIn: true, permissions },
];
function directory(owner: string): Directory {
  return {
    revision: 1,
    me: ME,
    networks: [{ id: NETWORK, name: 'Studio', owner }],
    people: [
      { id: ME, name: 'Alex', roles: [{ network: NETWORK, role: 'member' }], lastSeen: 1 },
      { id: SAM, name: 'Sam', roles: [], lastSeen: 1 },
    ],
    spaces: [],
    machines: [
      {
        id: HERE,
        name: 'Office',
        form: 'full',
        access: 'owner',
        system: 'linux',
        version: '1',
        owner: ME,
        agents: [],
        online: true,
        lastSeen: 1,
        remoteAccess: true,
      },
    ],
    sessions: [],
    connections: [],
  };
}
async function made(over: Partial<LibraryChange> = {}): Promise<LibraryChange> {
  const change: LibraryChange = {
    id: crypto.randomUUID(),
    base: 3,
    at: 1,
    reason: 'edit',
    author: { kind: 'person', id: SAM },
    state: 'pending',
    digest: '',
    files: [{ kind: 'put', path: PATH, previous: OLD, content: { text: 'proposed text' } }],
    ...over,
  };
  return { ...change, digest: await reviewDigest(change) };
}

const CONFLICT = Symbol('conflict');
type Request = { params?: Record<string, string>; body?: unknown };
/** Keeps what it is told, and refuses or loses the calls a test names. */
function createCloud(changes: LibraryChange[]) {
  const refused = new Map<string, NetworkErrorCode>();
  const lost = new Set<string>();
  const posted: { id: string; base: number; files: LibraryChange['files'] }[] = [];
  const noted: string[] = [];
  const friction: { id: string; what: string; [field: string]: unknown }[] = [];
  let roles: unknown = role([]);
  const find = (id?: string) => changes.find((c) => c.id === id);
  function answer(route: string, { params, body }: Request = {}): unknown {
    const at = changes.findIndex((c) => c.id === params?.id);
    switch (route) {
      case 'PUT collections/:id':
        return body;
      case 'GET current':
        return {
          n: 5,
          parent: 4,
          author: { kind: 'person', id: ME },
          approvedBy: ME,
          at: 1,
          note: `note${RLO}`,
        };
      case 'GET versions/:n/tree':
        return [{ path: PATH, oid: NOW, size: 3, kind: 'doc' }];
      case 'GET versions/:n/file':
        return { text: 'live text' };
      case 'GET history':
        return [answer('GET current')];
      case 'GET changes':
        return changes.map(({ files, ...c }) => ({
          ...c,
          names: files.map((f) => (f.kind === 'rename' ? f.to : f.path)),
          count: files.length,
        }));
      case 'GET changes/:id':
        return find(params?.id);
      case 'POST changes': {
        const request = body as LibraryChange;
        posted.push(request);
        const known = find(request.id);
        if (known) {
          const same =
            JSON.stringify([known.base, known.files, known.reason]) ===
            JSON.stringify([request.base, request.files, request.reason]);
          return same && 'id' in known.author && known.author.id === ME ? known : CONFLICT;
        }
        const next = {
          ...request,
          digest: 'd',
          at: 2,
          state: 'pending' as const,
          author: { kind: 'person' as const, id: ME },
        };
        changes.push(next);
        return next;
      }
      case 'POST friction': {
        const entry = body as { id: string; what: string };
        noted.push(entry.id);
        const known = friction.find((e) => e.id === entry.id);
        if (known) return known.what === entry.what ? {} : CONFLICT;
        friction.push({ ...entry, by: { kind: 'person', id: ME }, at: 1, handled: false });
        return {};
      }
      case 'GET friction':
        return { more: false, entries: friction };
      case 'POST changes/:id/withdraw':
      case 'POST changes/:id/decline':
      case 'POST changes/:id/approve':
        changes[at] = {
          ...changes[at],
          state: route.endsWith('withdraw')
            ? 'withdrawn'
            : route.endsWith('decline')
              ? 'declined'
              : 'approved',
        };
        return {};
      case 'POST changes/:id/approve-options':
        return { digest: find(params?.id)?.digest, options: {} };
      default:
        return [];
    }
  }
  const respond = async (route: string, request?: Request) => {
    const error = refused.get(route);
    if (error) return { ok: false, error };
    const value = answer(route, request);
    if (value === CONFLICT) return { ok: false, error: 'conflict' };
    if (lost.has(route)) return { ok: false, error: 'cloud_unreachable' };
    if (route === 'GET changes/:id' && !value) return { ok: false, error: 'not_found' };
    return { ok: true, value };
  };
  return {
    changes,
    posted,
    noted,
    friction,
    refused,
    lost,
    allow: (permissions: string[]) => {
      roles = role(permissions);
    },
    cloud: {
      library: vi.fn((_: string, route: string, request?: Request) => respond(route, request)),
      call: vi.fn(async (route: string) => {
        const error = refused.get(route);
        if (error) return { ok: false, error };
        if (route === 'GET account') return { ok: true, value: { passkeys: [{}] } };
        return { ok: true, value: roles };
      }),
    },
  };
}
type Page = 'changes' | 'history' | 'machines' | 'friction';
let unmount = async () => {};
// As Desktop does before it first paints.
beforeAll(loadEverything);
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});
const buttons = () => [...document.querySelectorAll('button')];
const button = (name: string) =>
  buttons().find((b) => b.textContent === name || b.getAttribute('aria-label') === name);
const click = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw Error(`Missing ${name}: ${buttons().map((b) => b.textContent)}`);
    found.focus();
    found.click();
  });
const refresh = () =>
  act(async () => void window.dispatchEvent(new Event('conduit-library-updated')));
const text = () => document.body.textContent ?? '';

async function mount(
  net: ReturnType<typeof createCloud>,
  {
    page,
    owner = ME,
    connect,
    review,
  }: {
    page?: Page;
    owner?: string;
    connect?: LibraryChange[];
    review?: { network: string; id: string };
  } = {},
) {
  const sign = vi.fn(async () => ({}));
  const preview: FolderPreview = {
    token: 't',
    collection: { id: 'notes-folder', name: 'Notes', paths: ['Notes'] },
    name: 'Notes',
    files: ['a.md', `b${RLO}.md`],
    excluded: [],
    total: 2,
    agentRoles: [],
  };
  const machine = {
    status: async () => ({ folders: [], imports: [], roles: [], unsent: 0, refused: [] }),
    folder: async () => preview,
    connect: vi.fn(async () => {
      net.changes.push(...(connect ?? []));
      return connect ?? [];
    }),
  } as unknown as LibraryMachine;
  const store = {
    ...createSignedOutNetwork(),
    directory: () => dir,
    thisMachine: HERE,
    cloud: net.cloud,
  } as unknown as NetworkStore;
  const dir = directory(owner);
  const bridge = { machine, sign };
  const go = vi.fn();
  const navigation = {
    place: { view: 'dashboard' as const, section: 'library' as const, page },
    go,
    back() {},
    forward() {},
  };
  function Frame() {
    const { header, content } = librarySection.useView({
      view: 'dashboard',
      section: 'library',
      page,
      ...(review ? { review } : {}),
    });
    return (
      <>
        <h1>{header.title}</h1>
        {header.add &&
          'menu' in header.add &&
          header.add.menu.map((entry) => (
            <button key={entry.label} onClick={() => entry.onClick?.()}>
              {entry.label}
            </button>
          ))}
        {header.add && 'run' in header.add && (
          <button onClick={header.add.run}>{header.add.label}</button>
        )}
        {content}
      </>
    );
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      <LibraryBridge.Provider value={bridge}>
        <NetworkStoreContext.Provider value={store}>
          <NavigationContext.Provider value={navigation}>
            <Frame />
          </NavigationContext.Provider>
        </NetworkStoreContext.Provider>
      </LibraryBridge.Provider>,
    ),
  );
  return { sign, machine, go };
}
const settled = (check: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {});
    check();
  });

it('opens the review selected in Needs you without choosing another pending change', async () => {
  const first = await made({ id: crypto.randomUUID(), reason: 'First proposal' });
  const second = await made({ id: crypto.randomUUID(), reason: 'The chosen proposal' });
  const net = createCloud([first, second]);
  await mount(net, { page: 'changes', review: { network: NETWORK, id: second.id } });
  await settled(() => {
    expect(button('Approve')).toBeDefined();
    expect(text()).toContain('The chosen proposal');
    expect(text()).not.toContain('First proposal');
  });
});

it.each(['approved', 'declined', 'withdrawn'] as const)(
  'an open review says that the change was %s elsewhere, and offers nothing more',
  async (state) => {
    const change = await made();
    const net = createCloud([change]);
    await mount(net, { page: 'changes' });
    await click('Review');
    expect(button('Approve')).toBeDefined();
    net.changes[0] = { ...change, state };
    await refresh();
    expect(button('Approve')).toBeUndefined();
    expect(button('Decline…')).toBeUndefined();
    expect(text().toLowerCase()).toContain(state);
    expect(text()).toContain('proposed text');
  },
);

it('new text waits until the person asks for it, and only the text on screen is approved', async () => {
  const change = await made();
  const net = createCloud([change]);
  const { sign } = await mount(net, { page: 'changes' });
  await click('Review');
  const next = await made({
    id: change.id,
    files: [{ kind: 'put', path: PATH, previous: OLD, content: { text: 'other words' } }],
  });
  net.changes[0] = next;
  await refresh();
  expect(text()).toContain('proposed text');
  expect(text()).not.toContain('other words');
  expect(button('Approve')).toBeUndefined();
  await click('Show');
  expect(text()).toContain('other words');
  expect(text()).not.toContain('proposed text');
  expect(sign).not.toHaveBeenCalled();
  await click('Approve');
  await settled(() => expect(sign).toHaveBeenCalledWith({}, next.digest));
});

it('a file erased from the change is noticed, though the change keeps its digest', async () => {
  const second = {
    kind: 'put' as const,
    path: 'b.md',
    previous: null,
    content: { text: 'secret' },
  };
  const change = await made({ files: [...(await made()).files, second] });
  const net = createCloud([change]);
  await mount(net, { page: 'changes' });
  await click('Review');
  net.changes[0] = { ...change, state: 'out_of_date', files: change.files.slice(0, 1) };
  await refresh();
  expect(button('Update')).toBeUndefined();
  await click('Show');
  expect(text()).not.toContain('secret');
  expect(button('Update')).toBeDefined();
});

it('a refused approval shows what became of the change', async () => {
  const change = await made();
  const net = createCloud([change]);
  await mount(net, { page: 'changes' });
  await click('Review');
  net.changes[0] = { ...change, state: 'approved' };
  net.refused.set('POST changes/:id/approve-options', 'stale');
  await click('Approve');
  await settled(() => expect(button('Approve')).toBeUndefined());
  expect(text()).toContain('proposed text');
});

it('a withdrawal whose answer is lost is looked up before anything is called failed', async () => {
  const change = await made({ author: { kind: 'person', id: ME } });
  const net = createCloud([change]);
  net.lost.add('POST changes/:id/withdraw');
  await mount(net, { page: 'changes' });
  await click('Review');
  await click('Withdraw');
  await settled(() => expect(button('Withdraw')).toBeUndefined());
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(text()).toContain('No changes');
});

it.each(['no_access', 'signed_out'] as const)(
  '%s takes the files off the screen',
  async (error) => {
    const net = createCloud([]);
    await mount(net);
    expect(text()).toContain('live text');
    for (const route of ['GET current', 'GET versions/:n/file']) net.refused.set(route, error);
    await refresh();
    expect(text()).not.toContain('live text');
    expect(button('Edit')).toBeUndefined();
    expect(button('New file')).toBeUndefined();
  },
);

it('a change this person may no longer see leaves the screen', async () => {
  const net = createCloud([await made()]);
  await mount(net, { page: 'changes' });
  await click('Review');
  net.refused.set('GET changes/:id', 'no_access');
  await refresh();
  expect(text()).not.toContain('proposed text');
  expect(button('Approve')).toBeUndefined();
  expect(button('Back')).toBeDefined();
});

it('offline keeps what was loaded', async () => {
  const net = createCloud([]);
  await mount(net);
  for (const route of ['GET current', 'GET versions/:n/file'])
    net.refused.set(route, 'cloud_unreachable');
  await refresh();
  expect(text()).toContain('live text');
  expect(text()).toContain('Offline');
});

it('roles that cannot be read take away nobody’s Approve in silence', async () => {
  const net = createCloud([await made()]);
  net.allow(['library.approve']);
  await mount(net, { page: 'changes', owner: SAM });
  await click('Review');
  expect(button('Approve')).toBeDefined();
  net.refused.set('GET networks/:id/roles', 'cloud_unreachable');
  await refresh();
  expect(button('Approve')).toBeDefined();
  expect(text()).toContain('Offline');
});

it('each action needs its own permission', async () => {
  const net = createCloud([await made(), await made({ state: 'out_of_date' })]);
  net.allow(['library.approve']);
  await mount(net, { page: 'changes', owner: SAM });
  await click('Review');
  expect(button('Approve')).toBeDefined();
  await click('Back');
  await act(async () =>
    buttons()
      .find((b) => b.textContent === 'Update')
      ?.click(),
  );
  expect(button('Update')).toBeUndefined();
  await unmount();
  net.allow(['library.propose']);
  await mount(net, { page: 'changes', owner: SAM });
  await click('Review');
  expect(text()).toContain('proposed text');
  expect(button('Approve')).toBeUndefined();
  expect(button('Decline…')).toBeUndefined();
});

it('text from others shows its hidden characters wherever it stands', async () => {
  const change = await made({
    reason: `why${RLO}`,
    files: [{ kind: 'delete', path: `x${RLO}.md`, previous: OLD }],
  });
  const net = createCloud([change]);
  await mount(net, { page: 'changes' });
  const raw = () =>
    document.body.innerHTML.includes(RLO) ||
    [...document.querySelectorAll('[title]')].some((e) => e.getAttribute('title')?.includes(RLO));
  expect(text()).toContain('x⟦U+202E⟧.md');
  expect(text()).toContain('why⟦U+202E⟧');
  expect(raw()).toBe(false);
  await click('Review');
  net.changes[0] = { ...change, state: 'declined', declineReason: `no${RLO}` };
  await refresh();
  expect(text()).toContain('no⟦U+202E⟧');
  expect(raw()).toBe(false);
  await unmount();
  await mount(net, { page: 'history' });
  expect(text()).toContain('note⟦U+202E⟧');
  expect(raw()).toBe(false);
  await unmount();
  await mount(net);
  await click('Folder…');
  expect(text()).toContain('b⟦U+202E⟧.md');
  expect(raw()).toBe(false);
});

it('a folder’s first change that wasn’t approved opens, and settling it leads to the others', async () => {
  const added = [
    await made({ reason: 'one' }),
    await made({ reason: 'two' }),
    await made({ reason: 'three' }),
  ];
  const net = createCloud([]);
  const { sign, go } = await mount(net, { connect: added });
  sign.mockResolvedValueOnce({}).mockRejectedValueOnce(new DOMException('', 'AbortError'));
  await click('Folder…');
  await click('Add to Library');
  await settled(() => expect(button('Approve')).toBeDefined());
  expect(net.changes.map((c) => c.state)).toEqual(['approved', 'pending', 'pending']);
  expect(text()).toContain('two');
  await click('Approve');
  await settled(() => expect(button('Approve')).toBeUndefined());
  expect(net.changes.map((c) => c.state)).toEqual(['approved', 'approved', 'pending']);
  expect(go).toHaveBeenCalledExactlyOnceWith({
    view: 'dashboard',
    section: 'library',
    page: 'changes',
  });
});

it('Update carries the live file’s version, and pressed again after a failed withdrawal posts no second one', async () => {
  const change = await made({ state: 'out_of_date', author: { kind: 'person', id: ME } });
  const net = createCloud([change]);
  await mount(net, { page: 'changes' });
  await click('Update');
  net.refused.set('POST changes/:id/withdraw', 'cloud_unreachable');
  await click('Update');
  await settled(() => expect(button('Approve')).toBeDefined());
  expect(net.posted[0]).toMatchObject({ base: 5, files: [{ previous: NOW }] });
  expect(text()).toContain('Offline');
  net.refused.clear();
  await click('Back');
  await click('Update');
  await click('Update');
  await settled(() => expect(net.changes[0].state).toBe('withdrawn'));
  expect(net.changes).toHaveLength(2);
  expect(new Set(net.posted.map((p) => p.id)).size).toBe(1);
  expect(button('Approve')).toBeDefined();
});

const type = (label: string, value: string) =>
  act(async () => {
    const field = document.querySelector(`[aria-label="${label}"]`);
    if (!field) throw Error(`Missing ${label}`);
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const outdated = (person = ME) =>
  made({ state: 'out_of_date', author: { kind: 'person', id: person } });

it('Update after a lost answer, also after leaving and coming back, makes one replacement', async () => {
  const net = createCloud([await outdated()]);
  net.lost.add('POST changes');
  net.refused.set('GET changes/:id', 'cloud_unreachable');
  await mount(net, { page: 'changes' });
  net.refused.clear();
  await click('Update');
  net.refused.set('GET changes/:id', 'cloud_unreachable');
  await click('Update');
  await settled(() => expect(text()).toContain('Offline'));
  await unmount();
  net.lost.clear();
  net.refused.clear();
  await mount(net, { page: 'changes' });
  await click('Update');
  await click('Update');
  await settled(() => expect(net.changes[0].state).toBe('withdrawn'));
  expect(net.changes).toHaveLength(2);
  expect(new Set(net.posted.map((p) => p.id)).size).toBe(1);
});

it('an Update whose answer is lost opens what it made', async () => {
  const net = createCloud([await outdated()]);
  net.lost.add('POST changes');
  await mount(net, { page: 'changes' });
  await click('Update');
  await click('Update');
  await settled(() => expect(button('Approve')).toBeDefined());
  expect(document.querySelector('[role=alert]')).toBeNull();
});

it('Update never withdraws someone else’s change', async () => {
  const net = createCloud([await outdated(SAM)]);
  await mount(net, { page: 'changes' });
  await click('Update');
  await click('Update');
  await settled(() => expect(button('Approve')).toBeDefined());
  expect(net.changes.map((c) => c.state)).toEqual(['out_of_date', 'pending']);
  expect(document.querySelector('[role=alert]')).toBeNull();
});

it('Update opens the replacement somebody else already made', async () => {
  const net = createCloud([await outdated(SAM)]);
  await mount(net, { page: 'changes' });
  await click('Update');
  await click('Update');
  await settled(() => expect(net.changes).toHaveLength(2));
  net.changes[1] = { ...net.changes[1], author: { kind: 'person', id: SAM } };
  await unmount();
  await mount(net, { page: 'changes' });
  await click('Update');
  await click('Update');
  await settled(() => expect(button('Approve')).toBeDefined());
  expect(net.changes).toHaveLength(2);
  expect(document.querySelector('[role=alert]')).toBeNull();
});

it('Update keeps the old change when its replacement was settled meanwhile', async () => {
  const net = createCloud([await outdated()]);
  await mount(net, { page: 'changes' });
  await click('Update');
  net.refused.set('POST changes/:id/withdraw', 'cloud_unreachable');
  await click('Update');
  await settled(() => expect(net.changes).toHaveLength(2));
  net.refused.clear();
  net.changes[1] = { ...net.changes[1], state: 'declined' };
  await click('Back');
  await click('Update');
  await click('Update');
  await settled(() => expect(text()).toContain('Declined'));
  expect(net.changes[0].state).toBe('out_of_date');
});

it('a proposal whose answer is lost opens, and text edited before a retry is never lost', async () => {
  const net = createCloud([]);
  net.lost.add('POST changes');
  await mount(net);
  await click('New file');
  await type('Path', 'a.md');
  await type('Content', 'first words');
  await click('Propose');
  await settled(() => expect(button('Approve')).toBeDefined());
  await unmount();

  const later = createCloud([]);
  later.lost.add('POST changes');
  later.refused.set('GET changes/:id', 'cloud_unreachable');
  await mount(later);
  await click('New file');
  await type('Path', 'a.md');
  await type('Content', 'first words');
  await click('Propose');
  await settled(() => expect(text()).toContain('Offline'));
  later.lost.clear();
  later.refused.clear();
  await type('Content', 'second words');
  await click('Propose');
  await settled(() => expect(text()).toContain('The earlier text is already proposed.'));
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label=Content]')?.value).toBe(
    'second words',
  );
  expect(later.changes).toHaveLength(1);
  await click('Propose');
  await settled(() => expect(button('Approve')).toBeDefined());
  expect(text()).toContain('second words');
  expect(later.changes).toHaveLength(2);
});

it('an entry whose answer is lost is added once', async () => {
  const net = createCloud([]);
  net.lost.add('POST friction');
  net.refused.set('GET friction', 'cloud_unreachable');
  await mount(net, { page: 'friction' });
  net.refused.clear();
  await refresh();
  await click('Add entry');
  await type('What happened?', 'It broke');
  net.refused.set('GET friction', 'cloud_unreachable');
  const add = () =>
    act(async () => document.querySelector<HTMLFormElement>('#lib-entry')?.requestSubmit());
  await add();
  await settled(() => expect(text()).toContain('Offline'));
  net.refused.clear();
  await add();
  await settled(() => expect(document.querySelector('[role=dialog]')).toBeNull());
  expect(net.friction).toHaveLength(1);
  expect(new Set(net.noted).size).toBe(1);
  expect(net.noted.length).toBeGreaterThan(1);
  await click('Add entry');
  net.lost.clear();
  await type('What happened?', 'Another');
  await add();
  await settled(() => expect(net.friction).toHaveLength(2));
});

it('a new name chosen after a lost answer isn’t lost either', async () => {
  const net = createCloud([]);
  net.lost.add('POST changes');
  net.refused.set('GET changes/:id', 'cloud_unreachable');
  await mount(net);
  await click('File details');
  await click('Rename');
  await type('Destination', 'one.md');
  await click('Propose');
  await settled(() => expect(text()).toContain('Offline'));
  net.lost.clear();
  net.refused.clear();
  await type('Destination', 'two.md');
  await click('Propose');
  await settled(() => expect(text()).toContain('The earlier text is already proposed.'));
  await click('Propose');
  await settled(() => expect(button('Approve')).toBeDefined());
  expect(net.changes.map((c) => c.files[0])).toMatchObject([
    { to: 'shop/one.md' },
    { to: 'shop/two.md' },
  ]);
});

it('an entry edited after a lost answer is kept beside the first one', async () => {
  const net = createCloud([]);
  await mount(net, { page: 'friction' });
  await click('Add entry');
  await type('What happened?', 'It broke');
  const add = () =>
    act(async () => document.querySelector<HTMLFormElement>('#lib-entry')?.requestSubmit());
  net.lost.add('POST friction');
  net.refused.set('GET friction', 'cloud_unreachable');
  await add();
  await settled(() => expect(text()).toContain('Offline'));
  net.lost.clear();
  net.refused.clear();
  await type('What happened?', 'It broke twice');
  await add();
  await settled(() => expect(text()).toContain('The earlier text is already added.'));
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="What happened?"]')?.value).toBe(
    'It broke twice',
  );
  await add();
  await settled(() => expect(document.querySelector('[role=dialog]')).toBeNull());
  expect(net.friction.map((e) => e.what)).toEqual(['It broke', 'It broke twice']);
});

it('Decline doesn’t come back by itself over new text', async () => {
  const change = await made();
  const net = createCloud([change]);
  await mount(net, { page: 'changes' });
  await click('Review');
  await click('Decline…');
  net.changes[0] = await made({
    id: change.id,
    files: [{ kind: 'put', path: PATH, previous: OLD, content: { text: 'other words' } }],
  });
  await refresh();
  await click('Show');
  expect(text()).toContain('other words');
  expect(document.querySelector('[role=dialog]')).toBeNull();
});

it('a Library file that is gone leaves the screen', async () => {
  const net = createCloud([]);
  await mount(net);
  expect(text()).toContain('live text');
  net.refused.set('GET versions/:n/file', 'not_found');
  await refresh();
  expect(text()).not.toContain('live text');
});

it('focus goes to the review and comes back to its row', async () => {
  const net = createCloud([await made(), await made({ reason: 'second' })]);
  await mount(net, { page: 'changes' });
  const row = buttons().filter((b) => b.textContent === 'Review')[1];
  await act(async () => {
    row.focus();
    row.click();
  });
  expect(document.activeElement?.contains(button('Approve') ?? null)).toBe(true);
  expect(document.activeElement).not.toBe(document.body);
  await click('Back');
  await settled(() =>
    expect(document.activeElement?.closest('.lib-row')?.textContent).toContain('second'),
  );
});

it('an error of an open dialog is inside it, where Tab reaches it, and has no raw code', async () => {
  const net = createCloud([await made()]);
  net.refused.set('POST changes/:id/decline', 'conflict');
  await mount(net, { page: 'changes' });
  await click('Review');
  await click('Decline…');
  await click('Decline');
  const alert = document.querySelector('[role=alert]');
  expect(alert?.closest('[role=dialog]')).not.toBeNull();
  expect(document.querySelectorAll('[role=alert]')).toHaveLength(1);
  expect(alert?.textContent).not.toBe('conflict');
  await click('Dismiss');
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(document.querySelector('[role=dialog]')).not.toBeNull();
});
