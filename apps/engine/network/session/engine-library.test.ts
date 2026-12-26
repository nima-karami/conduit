import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { LibraryRoute } from '@conduit/protocol/network/cloud-caller';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import { libraryRoutes } from '@conduit/protocol/network/library';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { z } from 'zod';
import { removeLibraryCopy } from '../../library/compose';
import { createEngineLibrary } from './engine-library';

const text = 'Read this first';
const oid = createHash('sha256')
  .update(`blob ${Buffer.byteLength(text)}\0${text}`)
  .digest('hex');
/** A Cloud with one file for one person. */
function cloudOf(person: string) {
  const answers: Partial<Record<LibraryRoute, unknown>> = {
    'GET current': {
      n: 1,
      parent: 0,
      at: 1,
      author: { kind: 'person', id: person },
      approvedBy: person,
      note: '',
      commit: 'a'.repeat(64),
    },
    'GET collections': [
      {
        id: randomUUID(),
        name: 'Notes',
        agentRoles: ['writer'],
        paths: ['notes'],
        spaces: [],
        people: [{ id: person, agentsToo: true, level: 'read-propose' }],
      },
    ],
    'GET versions/:n/tree': [{ path: 'notes/a.md', oid, size: text.length, kind: 'doc' }],
    'GET versions/:n/file': { text },
  };
  const asked: string[] = [];
  const posted: unknown[] = [];
  /** How it answers the next proposals, when not by taking them. */
  const refuse: 'no_access'[] = [];
  const reach = { down: false };
  return {
    reach,
    posted,
    refuse,
    /** Each sign-in makes the engine another machine. */
    device: randomUUID(),
    asked,
    async library<K extends LibraryRoute>(_network: string, route: K, ..._request: unknown[]) {
      asked.push(route);
      if (reach.down) return { ok: false as const, error: 'cloud_unreachable' as const };
      let answer = answers[route];
      if (route === 'POST changes') {
        const [{ body }] = _request as [{ body: unknown }];
        posted.push(body);
        const error = refuse.shift();
        if (error) return { ok: false as const, error };
        const { session: _session, ...change } = libraryRoutes['POST changes'].body.parse(body);
        const author = { kind: 'agent', machine: randomUUID(), person, session: 's' };
        answer = { ...change, author, state: 'pending', at: 1, digest: 'a'.repeat(43) };
      }
      const value = libraryRoutes[route].result.parse(answer);
      return { ok: true as const, value: value as z.output<(typeof libraryRoutes)[K]['result']> };
    },
  };
}
function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'engine-library-'));
  const id = randomUUID();
  const person = randomUUID();
  const listeners = new Set<(event: NetworkEvent | null) => void>();
  const at: {
    cloud: ReturnType<typeof cloudOf> | null;
    /** False until the Cloud has said which networks there are, in this process. */
    listed: boolean;
    /** Who this machine says it belongs to, from its own disk. Unused while a connection says so. */
    signedIn: { person: string; device: string } | null;
    /** What the list holds once it is known. */
    networks: string[];
  } = { cloud: cloudOf(person), listed: true, signedIn: null, networks: [id] };
  const first = at.cloud;
  const warn = vi.fn();
  const open = () =>
    createEngineLibrary({
      cloud: () => at.cloud,
      network: {
        self: () => (at.cloud ? { device: at.cloud.device, person } : null),
        networks: () =>
          at.cloud && at.listed
            ? at.networks.map((id) => ({ id, name: 'Mine', owner: person }))
            : null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      sessions: {
        running: () => [],
        all: () => ['s'],
        roots: () => ['/work'],
        role: () => 'writer',
        space: () => null,
      },
      directory,
      signedIn: {
        current: () => at.signedIn,
        onChange(listener) {
          const told = () => listener();
          listeners.add(told);
          return () => listeners.delete(told);
        },
      },
      changed: () => {},
      warn,
    });
  let library = open();
  onTestFinished(async () => {
    await library.close();
    rmSync(directory, { recursive: true, force: true });
  });
  // Each session may only ask so often.
  const read = () =>
    library.tools()?.call('read_library', { path: 'notes/a.md' }, randomUUID()) ??
    Promise.resolve(null);
  return {
    id,
    directory,
    who: { via: 'client', person, device: randomUUID() } as const,
    warn,
    first,
    read,
    listeners,
    library: () => library,
    async restart() {
      await library.close();
      library = open();
    },
    at,
    /** The engine starts again, and the Cloud can't be reached: no connection, only what is on disk. */
    async startOffline(signedIn: string | null = person) {
      await library.close();
      at.cloud = null;
      at.signedIn = signedIn === null ? null : { person: signedIn, device: first?.device ?? '' };
      library = open();
    },
    sign(cloud: typeof first) {
      at.cloud = cloud;
      for (const listener of [...listeners]) listener(null);
    },
    again: () => cloudOf(person),
    /** After whatever a change set going. */
    settled: () => new Promise<void>((resolve) => setTimeout(resolve, 100)),
    ready: () => vi.waitFor(async () => expect(await read()).toMatchObject({ ok: true }), 5000),
  };
}

it("gives the signed-in person's Library, nothing after a sign-out, and the next connection's after that", async () => {
  const s = setup();
  await s.ready();
  const mine = s.library().machine(s.who);
  expect(await mine().status({ network: s.id })).toMatchObject({ roles: ['writer'] });
  s.sign(null);
  expect(() => mine()).toThrow('Sign in to use Library.');
  expect(s.library().tools()).toBeNull();
  const next = s.again();
  s.sign(next);
  await s.ready();
  expect(next.asked).toContain('GET current');
  expect(await mine().status({ network: s.id })).toMatchObject({ roles: ['writer'] });
  expect(s.warn).not.toHaveBeenCalled();
});
it('keeps its copy when the engine only restarts', async () => {
  const s = setup();
  await s.ready();
  const before = s.first?.asked.filter((route) => route === 'GET versions/:n/file').length;
  await s.restart();
  await s.ready();
  expect(s.first?.asked.filter((route) => route === 'GET versions/:n/file')).toHaveLength(
    before ?? -1,
  );
});
it("keeps each connection's folder preview apart, and refuses everyone but the owner", async () => {
  const s = setup();
  await s.ready();
  const folder = mkdtempSync(join(tmpdir(), 'chosen-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const here = s.library().machine('local', async () => folder);
  const elsewhere = s.library().machine('local', async () => folder);
  expect(here()).toBe(here());
  const preview = await here().folder({ network: s.id });
  if (!preview) throw Error('No preview');
  await expect(
    elsewhere().connect({
      network: s.id,
      token: preview.token,
      collection: preview.collection.id,
    }),
  ).rejects.toThrow('Preview changed.');
  const stranger = s.library().machine({ ...s.who, person: randomUUID() });
  await expect(stranger().status({ network: s.id })).rejects.toThrow('Access denied.');
});
it('closes for good, also while it is changing over', async () => {
  const s = setup();
  s.sign(s.again());
  s.sign(s.again());
  await s.library().close();
  expect(s.library().tools()).toBeNull();
  expect(s.listeners.size).toBe(0);
  s.sign(s.again());
  expect(s.library().tools()).toBeNull();
});

const copyOf = (s: ReturnType<typeof setup>) =>
  join(s.directory, 'library', createHash('sha256').update(s.who.person).digest('hex'));
it('leaving removes the copy before the next Library opens, and gives nothing meanwhile', async () => {
  const s = setup();
  await s.ready();
  const mine = s.library().machine(s.who);
  const root = copyOf(s);
  expect(existsSync(root)).toBe(true);
  const removed = s.library().remove(s.who.person);
  expect(() => mine()).toThrow('Sign in to use Library.');
  expect(s.library().tools()).toBeNull();
  // The old connection can still say something before the machine's keys are gone.
  s.sign(s.first);
  await removed;
  s.sign(s.first);
  await vi.waitFor(() => expect(existsSync(root)).toBe(false));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(existsSync(root)).toBe(false);
  expect(s.library().tools()).toBeNull();
  s.sign(null);
  expect(existsSync(`${root}.remove`)).toBe(false);
  const next = s.again();
  s.sign(next);
  await s.ready();
  expect(next.asked).toContain('GET versions/:n/file');
  expect(s.warn).not.toHaveBeenCalled();
});
it('leaving also removes the copy of a person whose Library is not open', async () => {
  const s = setup();
  await s.ready();
  s.sign(null);
  await s.restart();
  expect(existsSync(copyOf(s))).toBe(true);
  await s.library().remove(s.who.person);
  expect(existsSync(copyOf(s))).toBe(false);
});
it("leaves another person's copy alone", async () => {
  const s = setup();
  await s.ready();
  await s.library().remove(randomUUID());
  expect(existsSync(join(copyOf(s), 'mirror.key'))).toBe(true);
});
it('says when a copy could not be removed, and leaving goes on', async () => {
  const s = setup();
  await s.ready();
  s.sign(null);
  await s.library().remove(randomUUID());
  const folder = join(s.directory, 'library');
  rmSync(folder, { recursive: true });
  writeFileSync(folder, 'in the way');
  await s.library().remove(s.who.person);
  expect(s.warn).toHaveBeenCalledOnce();
});

it('keeps the copy on loss of connection and allows explicit removal even after a failed open', async () => {
  const s = setup();
  await s.ready();
  const person = s.who.person;
  const root = join(s.directory, 'library', createHash('sha256').update(person).digest('hex'));
  s.sign(null);
  await s.library().close();
  expect(existsSync(join(root, 'mirror.key'))).toBe(true);
  writeFileSync(join(root, 'library.sqlite'), 'damaged');
  const close = vi.spyOn(DatabaseSync.prototype, 'close');
  try {
    s.sign(s.again());
    await s.restart();
    await vi.waitFor(() => expect(s.warn).toHaveBeenCalled());
    expect(close).toHaveBeenCalled();
  } finally {
    close.mockRestore();
  }
  s.sign(null);
  await s.library().close();
  await removeLibraryCopy(s.directory, person);
  expect(existsSync(root)).toBe(false);
});

it('finishes a marked removal on startup while signed out', async () => {
  const s = setup();
  await s.ready();
  s.sign(null);
  await s.library().close();
  const person = s.who.person;
  const root = join(s.directory, 'library', createHash('sha256').update(person).digest('hex'));
  writeFileSync(`${root}.remove`, person);
  writeFileSync(join(root, 'library.sqlite'), 'damaged');
  await s.restart();
  await s.library().close();
  expect(existsSync(root)).toBe(false);
  expect(existsSync(`${root}.remove`)).toBe(false);
  expect(s.warn).not.toHaveBeenCalled();
});

it('retries marked removals before the next sign-in and warns once for a persistent failure', async () => {
  const s = setup();
  await s.ready();
  const person = s.who.person;
  const root = join(s.directory, 'library', createHash('sha256').update(person).digest('hex'));
  const invalid = join(s.directory, 'library', `${'0'.repeat(64)}.remove`);
  writeFileSync(invalid, person);
  writeFileSync(`${root}.remove`, person);
  s.sign(s.again());
  await s.ready();
  expect(existsSync(`${root}.remove`)).toBe(false);
  s.sign(s.again());
  await s.ready();
  expect(s.warn).toHaveBeenCalledTimes(1);
});

it("reads the saved copy for this computer's own window while the Cloud is away", async () => {
  const s = setup();
  await s.ready();
  if (!s.first) throw Error('No Cloud');
  s.first.reach.down = true;
  const here = s.library().machine('local');
  const copy = await here().copy({});
  expect(copy).toMatchObject({
    person: s.who.person,
    network: s.id,
    networks: [{ id: s.id, name: 'Mine', owner: s.who.person }],
    head: { n: 1 },
    collections: [{ name: 'Notes' }],
    entries: [{ path: 'notes/a.md' }],
  });
  expect(copy?.updated).toBeGreaterThan(0);
  expect(await here().copyFile({ network: s.id, path: 'notes/a.md' })).toEqual({ text });
  await expect(here().copyFile({ network: s.id, path: 'notes/b.md' })).rejects.toThrow();
  await expect(here().copyFile({ network: randomUUID(), path: 'notes/a.md' })).rejects.toThrow();
  expect(await here().copy({ network: randomUUID() })).toBeNull();
});
it('gives the saved copy to nobody else', async () => {
  const s = setup();
  await s.ready();
  const others = {
    'the owner on another device': s.who,
    'another person': { ...s.who, person: randomUUID() },
    "the owner's agent": { ...s.who, via: 'agent', session: 's' },
  } as const;
  for (const [who, caller] of Object.entries(others)) {
    const calls = s.library().machine(caller);
    await expect(calls().copy({}), who).rejects.toThrow('Access denied.');
    await expect(calls().copyFile({ network: s.id, path: 'notes/a.md' }), who).rejects.toThrow(
      'Access denied.',
    );
  }
});
it('has no saved copy after 7 days without the Cloud, nor after a sign-out', async () => {
  // Before the Library opens: it keeps the clock it was opened with.
  onTestFinished(() => void vi.useRealTimers());
  vi.useFakeTimers({ toFake: ['Date'] });
  const s = setup();
  await s.ready();
  if (!s.first) throw Error('No Cloud');
  s.first.reach.down = true;
  const here = s.library().machine('local');
  const saved = await here().copy({});
  if (!saved) throw Error('No copy');
  vi.setSystemTime(saved.updated + 7 * 86400000 - 1000);
  expect(await here().copy({})).not.toBeNull();
  vi.setSystemTime(saved.updated + 7 * 86400000);
  expect(await here().copy({})).toBeNull();
  await expect(here().copyFile({ network: s.id, path: 'notes/a.md' })).rejects.toThrow();
  s.sign(null);
  expect(() => here()).toThrow('Sign in to use Library.');
});

const offlineCopy = async (s: ReturnType<typeof setup>) => s.library().machine('local')().copy({});
const waitForCopy = (s: ReturnType<typeof setup>) =>
  vi.waitFor(async () => expect(await offlineCopy(s)).not.toBeNull(), 5000);

it('reads the saved copy after a start without the Cloud, and changes nothing through the window', async () => {
  const s = setup();
  await s.ready();
  await s.startOffline();
  await waitForCopy(s);
  const here = s.library().machine('local');
  // An unknown list takes nothing away: what was sealed is still there afterwards.
  const sealed = () => {
    const db = new DatabaseSync(join(copyOf(s), 'library.sqlite'), { readOnly: true });
    try {
      return db.prepare("SELECT network, id FROM sealed WHERE id='head' OR length(id)=64").all();
    } finally {
      db.close();
    }
  };
  const before = sealed();
  expect(before).toHaveLength(2);
  await s.settled();
  expect(sealed()).toEqual(before);
  expect(await offlineCopy(s)).toMatchObject({
    person: s.who.person,
    networks: [{ id: s.id, name: 'Mine', owner: s.who.person }],
    entries: [{ path: 'notes/a.md' }],
  });
  expect(await here().copyFile({ network: s.id, path: 'notes/a.md' })).toEqual({ text });
  // Folders and settings don't start on a guess.
  await expect(here().status({ network: s.id })).rejects.toThrow('Sign in to use Library.');
  await expect(here().disconnect({ network: s.id, prefix: 'notes' })).rejects.toThrow(
    'Sign in to use Library.',
  );
  await expect(s.library().machine(s.who)().copy({})).rejects.toThrow('Access denied.');
  // Its agents read it too.
  expect(await s.read()).toMatchObject({ ok: true, value: { text } });
});
it('reads it also while a connection is there and the list of networks is not yet', async () => {
  const s = setup();
  await s.ready();
  s.at.listed = false;
  if (s.first) s.first.reach.down = true;
  await s.restart();
  await waitForCopy(s);
  expect(await s.read()).toMatchObject({ ok: true, value: { text } });
});
it('turns into the whole Library once the Cloud answers, and nothing was lost meanwhile', async () => {
  const s = setup();
  await s.ready();
  await s.startOffline();
  await waitForCopy(s);
  s.sign(s.first);
  await vi.waitFor(
    async () => expect(await s.library().machine('local')().status({ network: s.id })).toBeTruthy(),
    5000,
  );
  expect(await offlineCopy(s)).not.toBeNull();
});
it('gives a copy to no other person, and none without a sign-in', async () => {
  const s = setup();
  await s.ready();
  await s.startOffline(randomUUID());
  await s.settled();
  await expect(offlineCopy(s)).rejects.toThrow('Sign in to use Library.');
  await s.startOffline(null);
  await s.settled();
  await expect(offlineCopy(s)).rejects.toThrow('Sign in to use Library.');
  // Theirs is still there.
  await s.startOffline();
  await waitForCopy(s);
});
it('has no copy after a start without the Cloud once 7 days have passed', async () => {
  onTestFinished(() => void vi.useRealTimers());
  vi.useFakeTimers({ toFake: ['Date'] });
  const s = setup();
  await s.ready();
  vi.setSystemTime(Date.now() + 7 * 86400000);
  await s.startOffline();
  await s.settled();
  expect(await offlineCopy(s)).toBeNull();
  expect(await s.read()).toMatchObject({ ok: false });
});
it('lets a known list win over the copy', async () => {
  const s = setup();
  await s.ready();
  await s.startOffline();
  await waitForCopy(s);
  s.at.networks = [];
  // The list is known, and the person is in no network of it.
  s.at.cloud = s.first;
  if (s.first) s.first.reach.down = true;
  s.sign(s.first);
  await vi.waitFor(async () => expect(await offlineCopy(s)).toBeNull(), 5000);
});
it('removes the copy at a sign-out also when it was only being read', async () => {
  const s = setup();
  await s.ready();
  await s.startOffline();
  await waitForCopy(s);
  await s.library().remove(s.who.person);
  expect(existsSync(copyOf(s))).toBe(false);
});

const proposal = (path = 'notes/b.md') => ({
  requestId: randomUUID(),
  version: 1,
  reason: 'Add a note',
  files: [{ kind: 'put', path, previous: null, content: { text: 'More' } }],
});
const call = (s: ReturnType<typeof setup>, tool: string, args: object) =>
  s
    .library()
    .tools()
    ?.call(tool as 'submit_library_proposal', args, randomUUID());

it('keeps a proposal made after a start without the Cloud and sends it once on return', async () => {
  const s = setup();
  await s.ready();
  await s.startOffline();
  await waitForCopy(s);
  const args = proposal();
  expect(await call(s, 'submit_library_proposal', args)).toEqual({
    ok: true,
    value: { changeId: args.requestId, pending: true, queued: true },
  });
  // It outlives another start without the Cloud.
  await s.startOffline();
  await waitForCopy(s);
  s.sign(s.first);
  await vi.waitFor(() => expect(s.first?.posted).toHaveLength(1), 5000);
  await s.restart();
  await s.ready();
  await s.settled();
  expect(s.first?.posted).toMatchObject([{ id: args.requestId }]);
});
it('lets the Cloud judge a kept proposal once, and keeps its refusal', async () => {
  const s = setup();
  await s.ready();
  await s.startOffline();
  await waitForCopy(s);
  const args = proposal();
  await call(s, 'submit_library_proposal', args);
  s.first?.refuse.push('no_access');
  s.sign(s.first);
  await vi.waitFor(() => expect(s.first?.posted).toHaveLength(1), 5000);
  await s.restart();
  await s.ready();
  await s.settled();
  expect(s.first?.posted).toHaveLength(1);
  const calls = s.library().machine('local')();
  expect(await calls.status({ network: s.id })).toMatchObject({
    refused: [{ id: args.requestId, error: 'no_access' }],
  });
});
it('keeps no proposal the copy says the person may not make, and no friction', async () => {
  const s = setup();
  await s.ready();
  await s.startOffline();
  await waitForCopy(s);
  expect(await call(s, 'submit_library_proposal', proposal('elsewhere/b.md'))).toMatchObject({
    ok: false,
    error: 'no_access',
  });
  expect(
    await call(s, 'record_friction', { requestId: randomUUID(), what: 'It broke' }),
  ).toMatchObject({ ok: false, error: 'cloud_unreachable' });
});
