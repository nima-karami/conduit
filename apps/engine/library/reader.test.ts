import { createHash, randomBytes, randomUUID as uuid } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { LibraryRoute } from '@conduit/protocol/network/cloud-caller';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import { libraryRoutes } from '@conduit/protocol/network/library';
import { afterEach, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { createMirror } from './mirror';
import { createLibraryModule } from './reader';

const network = uuid(),
  person = uuid(),
  device = uuid(),
  space = uuid(),
  collection = uuid(),
  owner = uuid();
const directory = () => mkdtempSync(join(tmpdir(), 'mirror-'));
const clean: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of clean.splice(0)) await fn();
});
async function setup(apply = false) {
  const dir = directory();
  const state = {
    remote: 'notes/a',
    role: 'writer',
    level: 'read-propose',
    person,
    joined: true,
    unknown: false,
    treeCalls: 0,
    asked: 0,
    announce: (_: NetworkEvent | null) => {},
    onAsk: () => {},
    signout: false,
    refuse: [] as ('invalid' | 'no_access' | 'stale')[],
    notices: [] as unknown[],
    extra: false,
    time: 1000,
    n: 1,
    text: 'hello',
    broken: false,
    offline: false,
    onOffline: () => {},
    allowed: true,
    space: null as string | null,
    removed: false,
    posts: [] as unknown[],
  };
  const cloud = {
    async library<K extends LibraryRoute>(_: string, key: K, input: { body?: unknown } = {}) {
      if (state.signout) return { ok: false as const, error: 'signed_out' as const };
      if (state.offline)
        return {
          ok: false as const,
          get error() {
            state.onOffline();
            return 'cloud_unreachable' as const;
          },
        };
      if (state.removed) return { ok: false as const, error: 'no_access' as const };
      const oid = createHash('sha256')
        .update(`blob ${Buffer.byteLength(state.text)}\0${state.text}`)
        .digest('hex');
      const ok = (value: unknown) => ({
        ok: true as const,
        value: libraryRoutes[key].result.parse(value) as z.output<
          (typeof libraryRoutes)[K]['result']
        >,
      });
      switch (key) {
        case 'GET friction':
          state.posts.push(input);
          return ok({ entries: [], more: false });
        case 'PUT applied':
          return ok({});
        case 'GET current': {
          state.asked++;
          const answer = ok({
            n: state.n,
            parent: state.n - 1,
            at: 1,
            author: { kind: 'person', id: person },
            approvedBy: owner,
            note: '',
            commit: 'a'.repeat(64),
          });
          state.onAsk();
          return answer;
        }
        case 'GET collections':
          return ok([
            {
              id: collection,
              name: 'Notes',
              agentRoles: ['writer'],
              paths: ['notes'],
              spaces: [space],
              people: [{ id: person, agentsToo: state.allowed, level: state.level }],
            },
          ]);
        case 'GET versions/:n/tree':
          state.treeCalls++;
          return ok([
            { path: state.remote, oid, size: Buffer.byteLength(state.text), kind: 'doc' },
          ]);
        case 'GET versions/:n/file':
          return ok({ text: state.broken ? 'X'.repeat(state.text.length) : state.text });
        case 'GET changes/:id':
          return { ok: false as const, error: 'not_found' as const };
        case 'POST changes': {
          state.posts.push(input.body);
          const refusal = state.refuse.shift();
          if (refusal) return { ok: false as const, error: refusal };
          const { session, ...body } = libraryRoutes['POST changes'].body.parse(input.body);
          return ok({
            ...body,
            author: { kind: 'agent', machine: device, person, session: 'a' },
            state: 'pending',
            at: 1,
            digest: 'a'.repeat(43),
          });
        }
        default:
          throw Error(key);
      }
    },
  };
  const key = randomBytes(32);
  const create = () =>
    createLibraryModule({
      settings: apply
        ? { network, person, profiles: { claude: { root: join(dir, 'profile') } } }
        : undefined,
      onProposalRefused: (notice) => state.notices.push(notice),
      directory: dir,
      key,
      clock: () => state.time,
      cloud,
      network: {
        self: () => ({ person: state.person, device }),
        networks: () =>
          state.unknown
            ? null
            : state.joined
              ? [
                  { id: network, owner, name: 'Default' },
                  ...(state.extra ? [{ id: space, name: 'Other', owner }] : []),
                ]
              : [],
        onEvent: (fn) => {
          state.announce = fn;
          return () => {};
        },
      },
      sessions: {
        role: () => state.role,
        space: () => state.space,
        roots: () => [dir],
        running: () => [],
        all: () => [],
      },
    });
  let mod = create();
  const restart = async () => {
    await mod.close();
    mod = create();
    await mod.start();
    await mod.refresh();
    return mod;
  };
  clean.push(async () => {
    await mod.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await mod.start();
  await mod.refresh();
  const read = () => mod.tools.call('read_library', { path: 'notes/a' }, 'a');
  return { state, mod, read, dir, restart };
}
it('a failed integrity check keeps the last good copy and says so', async () => {
  const { mod, state, read } = await setup();
  expect(await read()).toMatchObject({ ok: true, value: { text: 'hello', version: 1 } });
  state.n++;
  state.broken = true;
  state.text = 'next';
  await mod.refresh();
  expect(await read()).toMatchObject({
    ok: true,
    value: { text: 'hello', version: 1, warning: 'integrity' },
  });
});
it('expires after seven days and clears revoked copies on return', async () => {
  const { mod, state, read } = await setup();
  state.offline = true;
  await mod.refresh();
  expect(await read()).toMatchObject({ ok: true, value: { lastUpdated: 1000 } });
  state.time += 7 * 86400000;
  expect(await read()).toMatchObject({ ok: false, error: 'expired' });
  state.offline = false;
  state.removed = true;
  await mod.refresh();
  expect((await read()).ok).toBe(false);
});
it('a role alone cannot widen access and leaving a space ends it', async () => {
  const { mod, state, read } = await setup();
  state.allowed = false;
  await mod.refresh();
  expect((await read()).ok).toBe(false);
  expect(await mod.tools.call('browse_library', {}, 'a')).toMatchObject({ value: { entries: [] } });
  state.space = space;
  expect((await read()).ok).toBe(true);
  state.space = null;
  expect((await read()).ok).toBe(false);
});
it('a key inside a proposal blocks it locally and names the file', async () => {
  const { mod, state } = await setup();
  expect(
    await mod.tools.call(
      'submit_library_proposal',
      {
        version: 1,
        requestId: uuid(),
        reason: 'edit',
        files: [
          {
            kind: 'put',
            path: 'notes/new',
            previous: null,
            content: { text: '-----BEGIN OPENSSH PRIVATE KEY-----' },
          },
        ],
      },
      'a',
    ),
  ).toMatchObject({ ok: false, message: expect.stringContaining('notes/new') });
  expect(state.posts).toEqual([]);
});
it('queues a proposal offline once and sends it on return', async () => {
  const { mod, state } = await setup();
  state.offline = true;
  const args = {
    version: 1,
    requestId: uuid(),
    reason: 'edit',
    files: [{ kind: 'put', path: 'notes/new', previous: null, content: { text: 'add' } }],
  };
  for (let n = 0; n < 2; n++)
    expect(await mod.tools.call('submit_library_proposal', args, 'a')).toMatchObject({
      ok: true,
      value: { pending: true },
    });
  expect(mod.queued(network)).toEqual([args.requestId]);
  state.offline = false;
  await mod.refresh();
  await mod.refresh();
  expect(state.posts).toHaveLength(1);
  expect(mod.queued(network)).toEqual([]);
});
const draft = () => ({
  version: 1,
  requestId: uuid(),
  reason: 'edit',
  files: [
    { kind: 'put', previous: null, path: 'notes/new', content: { text: 'recoverable draft' } },
  ],
});
it.each(['invalid', 'stale', 'no_access'] as const)(
  'keeps reads and delivers later proposals after %s',
  async (error) => {
    const { state, mod, read } = await setup();
    state.offline = true;
    const args = draft();
    for (const body of [args, draft()])
      expect(await mod.tools.call('submit_library_proposal', body, 'a')).toMatchObject({
        ok: true,
        value: { queued: true },
      });
    state.offline = false;
    state.refuse.push(error);
    await mod.refresh();
    expect((await read()).ok).toBe(true);
    expect(state.posts.length).toBe(2);
    expect(state.notices).toMatchObject([{ error, id: args.requestId, session: 'a' }]);
    expect(mod.refused(network)[0].files).toEqual(args.files);
    await mod.refresh();
    expect(state.posts.length).toBe(2);
  },
);
it('retains queued work across token expiry and a session ending', async () => {
  const { state, mod } = await setup();
  state.offline = true;
  await mod.tools.call('submit_library_proposal', draft(), 'a');
  state.offline = false;
  state.signout = true;
  await mod.refresh();
  state.signout = false;
  state.role = '';
  await mod.refresh();
  expect(state.posts).toHaveLength(1);
});
it('agent role and propose rights are independent of the space', async () => {
  const { state, mod, read } = await setup();
  expect((await read()).ok).toBe(true);
  state.role = 'guest';
  expect((await read()).ok).toBe(false);
  state.space = space;
  expect((await read()).ok).toBe(true);
  expect((await mod.tools.call('submit_library_proposal', draft(), 'a')).ok).toBe(false);
  state.role = 'writer';
  state.level = 'read';
  await mod.refresh();
  expect((await mod.tools.call('submit_library_proposal', draft(), 'a')).ok).toBe(false);
  state.level = 'read-propose';
  await mod.refresh();
  expect((await mod.tools.call('submit_library_proposal', draft(), 'a')).ok).toBe(true);
});
it('deletes expired blobs even if the clock is rolled back', async () => {
  const { state, read, dir } = await setup();
  const oid = createHash('sha256').update('blob 5\0hello').digest('hex');
  const raw = () => readFileSync(join(dir, 'library.sqlite'));
  expect(raw().includes(oid)).toBe(true);
  expect(raw().includes('notes/a')).toBe(false);
  expect(raw().includes('hello')).toBe(false);
  state.time += 7 * 86400000;
  expect(await read()).toMatchObject({ ok: false, error: 'expired' });
  state.time = 2000;
  expect((await read()).ok).toBe(false);
  expect(raw().includes(oid)).toBe(false);
});
it.each(['removed', 'left', 'switch'])('removes the copy after access ends: %s', async (reason) => {
  const { state, read, mod, dir } = await setup();
  const oid = createHash('sha256').update('blob 5\0hello').digest('hex');
  const raw = () => readFileSync(join(dir, 'library.sqlite'));
  expect(raw().includes(oid)).toBe(true);
  if (reason === 'removed') state.removed = true;
  if (reason === 'left') state.joined = false;
  if (reason === 'switch') {
    state.person = uuid();
    state.offline = true;
  }
  await mod.refresh();
  expect((await read()).ok).toBe(false);
  expect(raw().includes(oid)).toBe(false);
});
it('keeps networks distinct, resists rollback, and checks changed grants before replacement files', async () => {
  const { state, read, mod } = await setup();
  state.n = 3;
  state.text = 'third';
  state.extra = true;
  await mod.refresh();
  expect(
    await mod.tools.call('read_library', { network: 'Other', path: 'notes/a' }, 'a'),
  ).toMatchObject({ value: { text: 'third' } });
  state.n = 2;
  state.text = 'old';
  await mod.refresh();
  expect(await read()).toMatchObject({ value: { text: 'third', warning: 'integrity' } });
  state.n = 4;
  state.allowed = false;
  state.broken = true;
  await mod.refresh();
  expect((await read()).ok).toBe(false);
});
it('skips unchanged trees and searches the sealed files on a worker', async () => {
  const { state, mod } = await setup();
  await mod.refresh();
  expect(state.treeCalls).toBe(1);
  expect(await mod.tools.call('search_library', { query: 'hell' }, 'a')).toMatchObject({
    ok: true,
    value: { hits: [{ path: 'notes/a', line: 1 }] },
  });
});
it('a secret file does not freeze the rest of a new revision', async () => {
  const { state, mod, read } = await setup();
  state.n++;
  state.text = '-----BEGIN PRIVATE KEY-----';
  await mod.refresh();
  expect((await read()).ok).toBe(false);
  expect(await mod.tools.call('browse_library', {}, 'a')).toMatchObject({
    value: { version: 2, entries: [] },
  });
});
async function connection() {
  const fixture = await setup();
  const root = mkdtempSync(join(fixture.dir, 'files-'));
  const file = join(root, 'local');
  writeFileSync(file, 'first');
  const preview = await fixture.mod.folders.preview(root, []);
  const connect = () => fixture.mod.folders.connect(network, root, 'notes/folder', [], preview);
  return { ...fixture, root, file, connect };
}
it('does not leave a failed or stale connection behind', async () => {
  const { connect, state, mod, file } = await connection();
  state.offline = true;
  await expect(connect()).rejects.toThrow();
  expect(mod.folders.status(network)).toEqual([]);
  state.offline = false;
  writeFileSync(file, 'new');
  await expect(connect()).rejects.toThrow(/Preview/);
  await mod.refresh();
  expect(state.posts).toEqual([]);
});
it('never resends a declined change or attaches a different account after restart', async () => {
  const { connect, state, restart, file } = await connection();
  await connect();
  const second = await restart();
  expect(state.posts).toHaveLength(1);
  state.person = uuid();
  await second.refresh();
  writeFileSync(file, 'private');
  const third = await restart();
  expect(third.folders.status(network)).toEqual([]);
  expect(state.posts).toHaveLength(1);
});
it('splits proposals and numbers the parts', async () => {
  const { root, mod, state } = await connection();
  for (let i = 0; i < 16; i++) writeFileSync(join(root, String(i)), Buffer.alloc(1048576, 97));
  await mod.folders.connect(network, root, 'notes/big', [], await mod.folders.preview(root, []));
  expect(state.posts).toMatchObject([
    { reason: expect.stringContaining('1 of 2') },
    { reason: expect.stringContaining('2 of 2') },
  ]);
  state.n++;
  state.remote = 'notes/big/local';
  state.text = 'first';
  await mod.refresh();
  expect(state.posts).toHaveLength(2);
});
it.each(['mine', 'library'] as const)(
  'restores a folder conflict and resolves to %s',
  async (choice) => {
    const { state, connect, file, mod, restart } = await connection();
    await connect();
    state.remote = 'notes/folder/local';
    state.text = 'first';
    state.n++;
    await mod.refresh();
    writeFileSync(file, 'mine');
    state.text = 'library';
    state.n++;
    await mod.refresh();
    const next = await restart();
    expect(next.folders.status(network)[0]).toMatchObject({ state: 'conflict' });
    await next.folders.resolve(network, 'notes/folder', 'local', choice);
    expect(readFileSync(file, 'utf8')).toBe(choice);
    expect(next.folders.status(network)[0].state).toBe('connected');
    if (choice === 'mine')
      expect(state.posts.at(-1)).toMatchObject({
        files: [{ previous: createHash('sha256').update('blob 7\0library').digest('hex') }],
      });
  },
);
it('proposes removal when the folder vanished during downtime', async () => {
  const { root, state, connect, mod, restart } = await connection();
  await connect();
  state.remote = 'notes/folder/local';
  state.text = 'first';
  state.n++;
  await mod.refresh();
  rmSync(root, { recursive: true });
  await restart();
  expect(state.posts.at(-1)).toMatchObject({
    files: [{ kind: 'delete', path: 'notes/folder/local' }],
  });
});
it('refreshes the clock online after correcting a forward jump', async () => {
  const { state, read, mod } = await setup();
  state.time += 2 * 86400000;
  await mod.refresh();
  state.time = 2000;
  await mod.refresh();
  expect(await read()).toMatchObject({ ok: true, value: { lastUpdated: 2000 } });
});
it('rechecks the person and role after a worker answers and releases slots after each reply', async () => {
  const { mod, state } = await setup();
  const search = () => mod.tools.call('search_library', { query: 'hello' }, 'a');
  const byRole = search();
  state.role = 'guest';
  expect(await byRole).toMatchObject({ ok: false, error: 'no_access' });
  state.role = 'writer';
  const byPerson = search();
  state.person = uuid();
  expect(await byPerson).toMatchObject({ ok: false, error: 'no_access' });
  state.person = person;
  for (let i = 0; i < 2; i++)
    expect((await Promise.all(Array.from({ length: 4 }, search))).every((r) => r.ok)).toBe(true);
});
it('keeps both accounts’ connections on the same network', async () => {
  const { state, mod, connect, root, restart } = await connection();
  await connect();
  state.person = uuid();
  await mod.refresh();
  await mod.folders.connect(network, root, 'notes/other', [], await mod.folders.preview(root, []));
  state.person = person;
  const next = await restart();
  expect(next.folders.status(network).map((f) => f.prefix)).toEqual(['notes/folder']);
});
it.each([true, false])(
  'only confirmed denial revokes settings, even with an empty directory (%s)',
  async (empty) => {
    const { mod, state, dir } = await setup(true);
    const path = join(dir, 'profile', 'CLAUDE.md');
    state.remote = 'materialization.json';
    state.n++;
    state.text = JSON.stringify({ claude: [{ kind: 'block', text: 'shared' }] });
    await mod.refresh();
    const who = { person, via: 'client' as const };
    if (!mod.settings) throw Error();
    await mod.settings.confirm(who, mod.settings.preview(who).token);
    expect(readFileSync(path, 'utf8')).toContain('shared');
    state.unknown = true;
    state.offline = true;
    await mod.refresh();
    expect(readFileSync(path, 'utf8')).toContain('shared');
    state.unknown = false;
    state.joined = !empty;
    state.offline = empty;
    state.removed = !empty;
    await mod.refresh();
    expect(readFileSync(path, 'utf8')).not.toContain('shared');
  },
);
it('keeps the highest observed offline time across clock corrections', () => {
  const dir = directory();
  let now = 6000;
  const mirror = createMirror(
    dir,
    randomBytes(32),
    {
      async library() {
        throw Error();
      },
    },
    () => now,
  );
  try {
    mirror.save(network, 'head', Buffer.from(JSON.stringify({ updated: 1000 })));
    mirror.current(network);
    now = 2000;
    mirror.current(network);
    expect(mirror.open(network, 'clock')?.toString()).toBe('6000');
  } finally {
    mirror.close();
    rmSync(dir, { recursive: true });
  }
});

it('does not deliver friction after leaving the network during the read', async () => {
  const { mod, state } = await setup();
  const pending = mod.tools.call('read_friction', {}, 'worker');
  expect(state.posts).toHaveLength(1);
  state.joined = false;
  expect(await pending).toMatchObject({ ok: false, error: 'no_access' });
});
it('only reads friction on an explicit request with the calling session', async () => {
  const { mod, state, read } = await setup();
  await read();
  expect(state.posts).toEqual([]);
  expect((await mod.tools.call('read_friction', { session: 'fake' }, 'worker')).ok).toBe(false);
  expect((await mod.tools.call('read_friction', {}, 'worker')).ok).toBe(true);
  expect(state.posts).toEqual([{ query: { session: 'worker' }, signal: expect.any(AbortSignal) }]);
  state.removed = true;
  expect((await mod.tools.call('read_friction', {}, 'worker')).ok).toBe(false);
});
it('tells an agent to submit readable bytes as text even when offline', async () => {
  const { mod, state } = await setup();
  state.offline = true;
  const result = await mod.tools.call(
    'submit_library_proposal',
    {
      version: 1,
      requestId: uuid(),
      reason: 'edit',
      files: [
        {
          kind: 'put',
          path: 'notes/new',
          previous: null,
          content: { base64: Buffer.from('read me').toString('base64') },
        },
      ],
    },
    'a',
  );
  expect(result).toMatchObject({
    ok: false,
    error: 'invalid',
    message: 'Use text for UTF-8 files.',
  });
  expect(state.posts).toEqual([]);
});

it('keeps the offline copy when shutdown overlaps a refresh', async () => {
  const { state, mod, restart, read } = await setup();
  await Promise.all([mod.refresh(), mod.close()]);
  state.offline = true;
  await restart();
  expect(await read()).toMatchObject({ ok: true, value: { text: 'hello' } });
});
it('does not queue a proposal if close starts as the offline reply arrives', async () => {
  const { state, mod, restart } = await setup();
  state.offline = true;
  state.onOffline = () => {
    void mod.close();
  };
  const result = await mod.tools.call(
    'submit_library_proposal',
    {
      version: 1,
      requestId: uuid(),
      reason: 'edit',
      files: [{ kind: 'put', path: 'notes/new', previous: null, content: { text: 'add' } }],
    },
    'a',
  );
  expect(result).toMatchObject({ ok: false });
  expect((await restart()).queued(network)).toEqual([]);
});
it('does not purge cached networks when close interrupts refresh', async () => {
  const { state, mod, restart, read } = await setup();
  state.joined = false;
  const refreshing = mod.refresh();
  await Promise.all([mod.close(), refreshing]);
  state.joined = true;
  state.offline = true;
  await restart();
  expect(await read()).toMatchObject({ ok: true });
});

const announced = { t: 'library', network, version: 2 } as const;
it('asks again when an announcement comes while it is asking', async () => {
  const { state, read } = await setup();
  state.onAsk = () => {
    state.onAsk = () => {};
    // The answer on its way is already old.
    state.n++;
    state.text = 'newer';
    state.announce(announced);
  };
  state.announce(announced);
  await vi.waitFor(async () => expect(await read()).toMatchObject({ value: { text: 'newer' } }));
});
it('asks by itself within a minute, not at the same moment as other machines, and sooner after a failure', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const random = vi.spyOn(Math, 'random').mockReturnValue(0);
  try {
    const { state, mod } = await setup();
    const asks = async (ms: number) => {
      const before = state.asked;
      await vi.advanceTimersByTimeAsync(ms);
      return state.asked - before;
    };
    expect(await asks(59_999)).toBe(0);
    expect(await asks(1)).toBe(1);
    random.mockReturnValue(0.999);
    await mod.refresh();
    expect(await asks(49_000)).toBe(0);
    expect(await asks(2_000)).toBe(1);
    random.mockReturnValue(0);
    state.offline = true;
    await mod.refresh();
    state.offline = false;
    expect(await asks(5_000)).toBe(1);
    expect(await asks(59_999)).toBe(0);
  } finally {
    random.mockRestore();
    vi.useRealTimers();
  }
});
it('asks at once after an agent’s own proposal, and not for news about machines and sessions', async () => {
  const { state, mod } = await setup();
  const before = state.asked;
  // Comes with every report of a machine: its owner was just seen.
  const someone = { id: owner, name: 'Alice', roles: [], lastSeen: 2 };
  const removed = { machines: [], sessions: [], spaces: [], people: [], networks: [] };
  state.announce({
    t: 'directory',
    from: 1,
    to: 2,
    changed: { machines: [], sessions: [], people: [someone] },
    removed,
  });
  expect(state.asked).toBe(before);
  state.announce({
    t: 'directory',
    from: 2,
    to: 3,
    changed: {},
    removed: { ...removed, spaces: [space] },
  });
  await vi.waitFor(() => expect(state.asked).toBe(before + 1));
  await mod.refresh();
  const settled = state.asked;
  expect((await mod.tools.call('submit_library_proposal', draft(), 'a')).ok).toBe(true);
  await vi.waitFor(() => expect(state.asked).toBe(settled + 1));
});
it('writes nothing when nothing is new, and still knows after a restart when it last heard', async () => {
  const { state, mod, read, dir, restart } = await setup();
  const raw = () => readFileSync(join(dir, 'library.sqlite'));
  const before = raw();
  for (let i = 0; i < 3; i++) {
    state.time += 60_000;
    await mod.refresh();
    expect(await read()).toMatchObject({ value: { lastUpdated: state.time } });
  }
  expect(raw().equals(before)).toBe(true);
  state.offline = true;
  await restart();
  expect((await restart()).saved(network)?.updated).toBe(181_000);
});
it('closes also when the disk is full', async () => {
  const { state, mod, dir } = await setup();
  state.time += 60_000;
  await mod.refresh();
  using disk = new DatabaseSync(join(dir, 'library.sqlite'));
  disk.exec("CREATE TRIGGER full BEFORE INSERT ON sealed BEGIN SELECT RAISE(ABORT, 'full'); END");
  await expect(mod.close()).resolves.toBeUndefined();
});
it('proposes an edit in a connected folder soon after the Cloud could not be reached once', async () => {
  const { state, mod, dir } = await setup();
  const root = join(dir, 'files');
  mkdirSync(root);
  writeFileSync(join(root, 'local'), 'first');
  await mod.folders.connect(network, root, 'notes/f', [], await mod.folders.preview(root, []));
  await mod.refresh();
  const before = state.posts.length;
  state.offline = true;
  state.onOffline = () => {
    state.offline = false;
  };
  writeFileSync(join(root, 'local'), 'second');
  await vi.waitFor(() => expect(state.posts.length).toBeGreaterThan(before), 9000);
}, 15_000);
it('proposes an edit soon also after many failures', async () => {
  const { state, mod, dir } = await setup();
  const root = join(dir, 'files');
  mkdirSync(root);
  writeFileSync(join(root, 'local'), 'first');
  await mod.folders.connect(network, root, 'notes/f', [], await mod.folders.preview(root, []));
  await mod.refresh();
  const before = state.posts.length;
  state.offline = true;
  for (let i = 0; i < 6; i++) await mod.refresh();
  // The proposal fails, and so does the refresh it asks for.
  const failed = vi.fn();
  state.onOffline = failed;
  writeFileSync(join(root, 'local'), 'second');
  await vi.waitFor(() => expect(failed.mock.calls.length).toBeGreaterThan(1), 5000);
  state.offline = false;
  await vi.waitFor(() => expect(state.posts.length).toBeGreaterThan(before), 12_000);
}, 25_000);
it('keeps when it last heard at least every hour, so that a crash costs little', async () => {
  const { state, mod, dir } = await setup();
  const before = readFileSync(join(dir, 'library.sqlite'));
  state.time += 3_600_000;
  await mod.refresh();
  expect(readFileSync(join(dir, 'library.sqlite')).equals(before)).toBe(false);
});

it.each(['before the start', 'while connected'])(
  'notices within seconds that a connected folder is back, asking the Cloud nothing meanwhile: gone %s',
  async (when) => {
    const { state, mod, dir, restart } = await setup();
    const drive = join(dir, 'drive');
    const root = join(drive, 'files');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'local'), 'first');
    await mod.folders.connect(
      network,
      root,
      'notes/drive',
      [],
      await mod.folders.preview(root, []),
    );
    cpSync(drive, `${drive}.copy`, { recursive: true });
    const unplug = () => rmSync(drive, { recursive: true });
    if (when === 'before the start') unplug();
    const next = await restart();
    const status = () => next.folders.status(network)[0].state;
    if (when === 'while connected') {
      expect(status()).toBe('connected');
      unplug();
      await next.refresh();
    }
    await vi.waitFor(() => expect(status()).toBe('unavailable'), 10_000);
    const { asked } = state;
    const posts = state.posts.length;
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    expect(state.asked).toBe(asked);
    cpSync(`${drive}.copy`, drive, { recursive: true });
    await vi.waitFor(() => expect(status()).toBe('connected'), 8_000);
    await vi.waitFor(() => expect(state.asked).toBe(asked + 1), 2_000);
    // Files that vanish under a watch can be a deletion, which is proposed.
    if (when === 'before the start') expect(state.posts).toHaveLength(posts);
  },
  40_000,
);
