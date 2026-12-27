import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import {
  agentOf,
  connectAgent,
  type Engine,
  runsOf,
  sessionsOf,
  soon,
  startEngine,
  workbench,
} from '../../../../test/integration/engine/network-engine';
import * as keyStores from '../identity/key-store';
import { checkWindowsStorage, openPrivateDatabase, UnsafePrivateStorage } from '../private-storage';

// The real wait is a minute, and attention.test.ts holds it to that.
vi.mock('./attention', async (original) => {
  const real = await original<typeof import('./attention')>();
  const createWorkerPresence: typeof real.createWorkerPresence = (db, machine, deliver, warn) =>
    real.createWorkerPresence(db, machine, deliver, warn, 200);
  return { ...real, createWorkerPresence };
});

const EVERYONE = '*S-1-1-0';
function letEveryoneRead(path: string) {
  const directory = statSync(path).isDirectory();
  if (process.platform === 'win32') {
    const rule = directory ? `${EVERYONE}:(OI)(CI)(R)` : `${EVERYONE}:(R)`;
    execFileSync('icacls', [path, '/grant', rule], { windowsHide: true });
  } else chmodSync(path, directory ? 0o755 : 0o644);
  expect(() => expectPrivate(path)).toThrow();
}
function expectPrivate(path: string) {
  const directory = statSync(path).isDirectory();
  if (process.platform !== 'win32')
    expect(statSync(path).mode & 0o777).toBe(directory ? 0o700 : 0o600);
  else if (directory) checkWindowsStorage(path, [], 'test');
  else checkWindowsStorage(dirname(path), [basename(path)], 'test');
}

/** The test Cloud has no published Library, so this answers for it: version 1, with these files. */
function publish(e: Engine, files: Record<string, string>) {
  const person = e.owner.id;
  const author = { kind: 'person', id: person };
  const version = { n: 1, parent: 0, at: 1, author, approvedBy: person, note: '' };
  const answers: Record<string, unknown> = {
    'GET current': { ...version, commit: 'a'.repeat(64) },
    'GET collections': [],
    'GET versions/1/tree': Object.entries(files).map(([path, text]) => ({
      path,
      oid: createHash('sha256')
        .update(`blob ${Buffer.byteLength(text)}\0${text}`)
        .digest('hex'),
      size: Buffer.byteLength(text),
      kind: 'other',
    })),
    'PUT applied': {},
    'POST friction': {},
  };
  const sent: { route: string; body: unknown }[] = [];
  const pass = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const prefix = `/v2/library/${e.owner.network}/`;
    if (!url.pathname.startsWith(prefix)) return pass(input, init);
    const route = `${init?.method} ${url.pathname.slice(prefix.length)}`;
    if (init?.method !== 'GET') sent.push({ route, body: JSON.parse(String(init?.body)) });
    if (route === 'GET versions/1/file')
      return Response.json({
        ok: true,
        value: { text: files[url.searchParams.get('path') ?? ''] },
      });
    return Object.hasOwn(answers, route)
      ? Response.json({ ok: true, value: answers[route] })
      : pass(input, init);
  });
  onTestFinished(() => void vi.restoreAllMocks());
  return sent;
}
it("gives agents the network's Library while signed in, beside this computer's own", async () => {
  const e = await startEngine({ listen: true });
  writeFileSync(join(e.work, 'start.md'), 'Start here');
  const agent = await agentOf(e);
  const source = { name: 'Files', kind: 'folder', path: e.work, exclude: [] };
  const notes = { id: 'c-00000001', name: 'Notes', sources: [{ id: 's-00000001', ...source }] };
  const roleCollections = { worker: [notes.id], lead: [notes.id] };
  expect(
    await e.call('library.save', { next: { rev: 0, collections: [notes], roleCollections } }),
  ).toMatchObject({ result: { ok: true } });
  const read = () => agent.call('read_library', { path: 'Notes/Files/start.md' });
  expect(await read()).toMatchObject({ structuredContent: { text: 'Start here' } });
  expect(await agent.tools()).not.toContain('read_friction');

  const before = agent.told();
  await e.join();
  await vi.waitFor(() => expect(agent.told()).toBeGreaterThan(before), soon);
  expect(await agent.tools()).toContain('read_friction');
  await vi.waitFor(
    async () =>
      expect(await agent.call('read_friction', {})).toMatchObject({
        structuredContent: { entries: [], more: false },
      }),
    soon,
  );
  expect(await read()).toMatchObject({ structuredContent: { text: 'Start here' } });

  expect(await e.call('network.leave', {})).toMatchObject({ result: { ok: true } });
  await vi.waitFor(async () => expect(await agent.tools()).not.toContain('read_friction'), soon);
  expect(await agent.call('read_friction', {})).toMatchObject({
    structuredContent: { error: { reason: 'signed_out' } },
  });
  expect(await read()).toMatchObject({ structuredContent: { text: 'Start here' } });
}, 45000);

it("applies the Library's settings to the agents here after preview and confirm, and takes them back", async () => {
  const e = await startEngine({ listen: true });
  const file = join(e.userData, '.claude', 'CLAUDE.md');
  mkdirSync(join(e.userData, '.claude'));
  writeFileSync(file, 'My own line');
  const registration = { kind: 'registration', name: 'shared', value: { command: 'false' } };
  const manifest = { claude: [{ kind: 'block', text: 'Shared line' }, registration] };
  // Beside Claude Code's folder, where it looks when nobody moved that folder.
  const registrations = join(e.userData, '.claude.json');
  const sent = publish(e, { 'materialization.json': JSON.stringify(manifest) });
  const agent = await agentOf(e);
  await e.join();
  const { network } = e.owner;
  await e.call('workbench.open', { client: 'window' });
  const library = async (call: string, more = {}) => {
    const { result } = z.object({ result: z.unknown() }).parse(
      await e.call('workbench.call', {
        client: 'window',
        call: `library.${call}`,
        args: [{ network, ...more }],
      }),
    );
    return result;
  };
  const { token } = z
    .object({ token: z.string() })
    .parse(await vi.waitFor(() => library('preview', { choices: [] }), soon));
  expect(readFileSync(file, 'utf8')).toBe('My own line');
  await library('confirm', { token, choices: [] });
  expect(readFileSync(file, 'utf8')).toContain('My own line');
  expect(readFileSync(file, 'utf8')).toContain('Shared line');
  expect(readFileSync(registrations, 'utf8')).toContain('shared');
  expect(existsSync(join(e.userData, '.codex'))).toBe(false);
  expect(sent.findLast((s) => s.route === 'PUT applied')?.body).toEqual([
    { harness: 'claude', state: 'up_to_date', version: 1 },
    { harness: 'codex', state: 'not_installed', version: null },
  ]);

  const requestId = randomUUID();
  expect(await agent.call('record_friction', { what: 'It broke', requestId })).toMatchObject({
    structuredContent: { entryId: requestId },
  });
  expect(sent.filter((s) => s.route === 'POST friction')).toEqual([
    {
      route: 'POST friction',
      body: { id: requestId, what: 'It broke', session: sessionsOf(e)[0].id },
    },
  ]);

  expect(await e.call('network.leave', {})).toMatchObject({ result: { ok: true } });
  for (const path of [file, registrations])
    expect(existsSync(path) ? readFileSync(path, 'utf8') : '').not.toMatch(/shared/i);
  expect(readFileSync(file, 'utf8')).toContain('My own line');
}, 45000);

it('confirms startup and an update through the Desktop connection that offered it', async () => {
  const e = await startEngine();
  const settings = () => e.call('machine.settings', {});
  const value = (of: object) => ({ result: { ok: true, value: of } });
  expect(await settings()).toMatchObject(value({ startsWithComputer: null, update: null }));
  await e.call('desktop.startup', { on: false });
  const changed = e.call('machine.change', { set: 'startsWithComputer', to: true });
  await vi.waitFor(() => expect(e.emit).toHaveBeenCalledWith('desktop.setStartup', { on: true }));
  await e.call('desktop.startup', { on: true });
  expect(await changed).toMatchObject(value({ startsWithComputer: true }));

  await e.call('desktop.updateOffer', { version: '10.0.0' });
  expect(await settings()).toMatchObject(value({ update: { version: '10.0.0' } }));
  expect(await e.call('machine.update', { version: '11.0.0' })).toMatchObject({
    result: { ok: false },
  });
  expect(await e.call('machine.update', { version: '10.0.0' })).toMatchObject({
    result: { ok: true },
  });
  expect(e.emitTo).toHaveBeenCalledExactlyOnceWith(e.peer, 'desktop.installUpdate', {
    version: '10.0.0',
  });
  await e.call('desktop.updateOffer', { version: '10.0.0' });
  e.services().disconnected(e.peer);
  expect(await settings()).toMatchObject(value({ startsWithComputer: null, update: null }));
}, 35000);

it('a start on this computer asked for twice opens one agent, also after a restart', async () => {
  const e = await startEngine();
  const launchId = randomUUID();
  const start = (more = {}) =>
    e.call('sessions.create', { agentId: 'cli:claude', home: e.work, launchId, ...more });
  const [a, b] = await Promise.all([start(), start()]);
  expect(a).toMatchObject({ result: { sessionId: expect.any(String) } });
  expect(b).toEqual(a);
  expect(sessionsOf(e)).toHaveLength(1);
  await e.restart();
  const before = sessionsOf(e);
  expect(await start()).toEqual(a);
  await expect(start({ name: 'Another' })).rejects.toMatchObject({ kind: 'conflict' });
  await expect(start({ launchId: randomUUID(), space: randomUUID() })).rejects.toMatchObject({
    message: 'unknown-space',
  });
  expect(sessionsOf(e)).toEqual(before);
}, 35000);

it("starts and stops the owner's agent from another device, once, in the Cloud's space", async () => {
  const e = await startEngine();
  const { client, machine, directory } = await e.join();
  await e.call('projects.create', { name: 'Shop' });
  const space = await vi.waitFor(async () => {
    const found = (await directory()).spaces.find((s) => s.name === 'Shop');
    if (!found) throw Error('Not adopted yet');
    return found;
  }, soon);
  // This computer's app hears which space it is, now and whenever it asks.
  const named = [expect.objectContaining({ name: 'Shop', space: space.id })];
  await vi.waitFor(
    () => expect(e.emit).toHaveBeenCalledWith('data.changed', { store: 'projects', value: named }),
    soon,
  );
  expect(e.services().core.snapshot().stores.projects).toEqual(named);
  const remote = await workbench(e.cloud.connect(client), machine);
  const start = {
    path: e.work,
    agentId: 'claude',
    launchId: randomUUID(),
    space: space.id,
    firstMessage: 'Fix the login page',
  };
  const answer = await remote.start(start);
  expect(answer).toMatchObject({ sessionId: expect.any(String) });
  expect(answer).not.toHaveProperty('error');
  // The reply was lost, so the client asks again.
  expect(await remote.start(start)).toMatchObject({ sessionId: answer.sessionId });
  expect(runsOf(e)).toBe(1);
  const { projects } = e.services().core.snapshot().stores;
  expect(projects).toHaveLength(1);
  expect(sessionsOf(e)).toMatchObject([{ id: answer.sessionId, projectId: projects[0].id }]);
  const { threads } = e.services().core.snapshot().mcp;
  expect(threads.map((t) => t.participants)).toEqual([['you', 'claude-1']]);
  await vi.waitFor(
    async () => expect((await directory()).sessions).toMatchObject([{ space: space.id }]),
    soon,
  );
  await remote.post({ type: 'visible', ids: [] });
  await vi.waitFor(
    () => expect(remote.messages.findLast((m) => m.type === 'state')?.projects).toEqual(named),
    soon,
  );
  await remote.post({ type: 'kill', id: answer.sessionId });
  await vi.waitFor(() => expect(sessionsOf(e)).toEqual([]), soon);
  expect(remote.closed).not.toHaveBeenCalled();
  // Nobody is signed in, so it is no longer anyone's space.
  await e.call('network.leave', {});
  expect(e.services().core.snapshot().stores.projects[0]).not.toHaveProperty('space');
  const told = e.emit.mock.calls.findLast(([, data]) => data.store === 'projects');
  expect(told?.[1].value).toEqual([expect.not.objectContaining({ space: expect.anything() })]);
}, 45000);

it("another person who signs in gets none of the last one's projects as spaces", async () => {
  const e = await startEngine();
  const first = await e.join();
  const spacesOf = async (from: typeof first) =>
    (await from.directory()).spaces.map(({ id, name }) => ({ id, name }));
  await e.call('projects.create', { name: 'Shop' });
  await vi.waitFor(async () => expect(await spacesOf(first)).toHaveLength(1), soon);
  const shop = await spacesOf(first);
  await e.call('network.leave', {});
  const next = await e.join(e.cloud.person('Next').id);
  await e.call('projects.create', { name: 'New' });
  await vi.waitFor(async () => expect(await spacesOf(next)).toHaveLength(1), soon);
  expect(await spacesOf(next)).toMatchObject([{ name: 'New' }]);
  const { projects } = e.services().core.snapshot().stores;
  expect(projects.map((p) => p.name)).toEqual(['Shop', 'New']);
  expect(JSON.stringify(projects)).not.toContain(e.owner.id);
  await e.call('network.leave', {});
  await e.restart();
  const back = await e.join();
  const known = () =>
    e
      .services()
      .core.snapshot()
      .stores.projects.map((p) => p.space ?? null);
  await vi.waitFor(() => expect(known()).toEqual([shop[0].id, null]), soon);
  expect(await spacesOf(back)).toEqual(shop);
}, 60000);
it('signing out in an app and in again keeps the machine, its sessions and its spaces', async () => {
  const e = await startEngine();
  const { client, machine, directory } = await e.join();
  await e.call('projects.create', { name: 'Shop' });
  const seen = async () => (await directory()).spaces.map(({ id, name }) => ({ id, name }));
  await vi.waitFor(async () => expect(await seen()).toHaveLength(1), soon);
  const before = await seen();
  e.cloud.revoke(client.id);
  const state = await e.call('network.state', { prepare: true });
  expect(state).toMatchObject({ result: { value: { state: 'connected', machine } } });
  const back = await e.signIn();
  await workbench(e.cloud.connect(back.client), machine);
  const now = await back.directory();
  expect(now.machines.map((m) => m.id)).toEqual([machine]);
  expect(now.spaces.map(({ id, name }) => ({ id, name }))).toEqual(before);
}, 45000);
it("another person's project never becomes the owner's space by signing out and in", async () => {
  const e = await startEngine();
  const first = await e.join();
  const { id } = e.cloud.person('Friend');
  const { network } = e.owner;
  e.cloud.addMember(network, id);
  const shared = { id: randomUUID(), network, name: 'Shop', owner: id, sessions: [] };
  e.cloud.setSpaces([{ ...shared, people: [e.owner.id] }]);
  const remote = await workbench(e.cloud.connect(first.client), first.machine);
  const start = { path: e.work, agentId: 'claude', launchId: randomUUID(), space: shared.id };
  expect(await remote.start({ ...start, confirm: { guests: [], rules: [] } })).toMatchObject({
    refusal: { reason: 'needs_confirmation', gains: [{ linkId: id, name: 'Friend' }] },
  });
  const { sessionId } = await remote.start({ ...start, confirm: { guests: [id], rules: [] } });
  expect(sessionId).toEqual(expect.any(String));
  const spaceOf = async (from: typeof first) =>
    (await from.directory()).sessions.find(
      (s) => s.machine === from.machine && s.session === sessionId,
    )?.space;
  await vi.waitFor(async () => expect(await spaceOf(first)).toBe(shared.id), soon);

  await e.call('network.leave', {});
  const again = await e.join();
  expect(again.machine).not.toBe(first.machine);
  const spaces = async () =>
    (await again.directory()).spaces.map(({ name, owner }) => [name, owner === id]);
  // Adopted after the friend's would have been, because projects are taken in their order.
  await e.call('projects.create', { name: 'Mine' });
  await vi.waitFor(async () => expect(await spaces()).toContainEqual(['Mine', false]), soon);
  expect((await spaces()).sort()).toEqual([
    ['Mine', false],
    ['Shop', true],
  ]);
  // Now the owner has one of that name too.
  await e.call('projects.create', { name: 'Shop' });
  await vi.waitFor(async () => expect(await spaces()).toContainEqual(['Shop', false]), soon);
  await vi.waitFor(async () => expect(await spaceOf(again)).toBeNull(), soon);
  const projects = e
    .services()
    .core.snapshot()
    .stores.projects.filter((p) => p.name === 'Shop');
  expect(projects).toHaveLength(2);
}, 45000);
it('a guest starts an agent only with Control and start, as themselves, and the owner can see it', async () => {
  const e = await startEngine();
  const { client, machine, directory } = await e.join();
  const guest = e.cloud.person('Guest');
  e.cloud.addMember(e.owner.network, guest.id);
  const grant = (level: 'control' | 'control-start') =>
    e.cloud.setGrants([
      {
        by: e.owner.id,
        network: e.owner.network,
        to: guest.id,
        agentsToo: false,
        level,
        on: { kind: 'machine', id: machine },
      },
    ]);
  grant('control');
  const peer = e.cloud.connect(await e.cloud.device(guest.id, 'client'));
  const start = { path: e.work, agentId: 'claude', launchId: randomUUID() };
  // Control lets them stay connected, so the refusal is an answer and not a closed line.
  await vi.waitFor(async () => {
    const refused = await workbench(peer, machine);
    expect(await refused.start(start)).toMatchObject({ error: 'access-ended' });
    expect(refused.closed).not.toHaveBeenCalled();
  }, soon);
  expect(sessionsOf(e)).toEqual([]);

  grant('control-start');
  const allowed = await vi.waitFor(async () => {
    const channel = await workbench(peer, machine);
    const answer = await channel.start({ ...start, brief: { kind: 'file', path: '/etc/hosts' } });
    expect(answer).toMatchObject({ error: 'brief-unreadable' });
    return channel;
  }, soon);
  expect(await allowed.start({ ...start, space: undefined, launchId: undefined })).toMatchObject({
    error: 'server-unavailable',
  });
  expect(sessionsOf(e)).toEqual([]);
  const answer = await allowed.start({ ...start, firstMessage: 'Look at the tests' });
  expect(answer).toMatchObject({ sessionId: expect.any(String) });
  expect(sessionsOf(e)).toMatchObject([{ home: e.work }]);
  const [thread] = e.services().core.snapshot().mcp.threads;
  expect(thread.participants).toEqual([
    expect.stringContaining(guest.id),
    expect.stringMatching(/^claude/),
  ]);
  await vi.waitFor(
    () =>
      expect(e.cloud.activity).toMatchObject([
        { session: answer.sessionId, who: guest.id, what: 'session-started' },
      ]),
    soon,
  );

  const own = await workbench(e.cloud.connect(client), machine);
  // What a guest opens is not among the owner's own folders.
  expect(await own.ask('folders.recent')).toMatchObject({
    value: { ok: true, value: { recent: [] } },
  });
  const mine = await own.start({ ...start, launchId: randomUUID() });
  expect(await own.ask('folders.recent')).toMatchObject({
    value: { ok: true, value: { recent: [e.work] } },
  });
  const second = await allowed.start({ ...start, launchId: randomUUID() });
  const known = async () =>
    expect((await directory()).sessions.map((s) => s.session)).toEqual(
      expect.arrayContaining([answer.sessionId, mine.sessionId, second.sessionId]),
    );
  await vi.waitFor(known, soon);
  const told = { session: second.sessionId, what: 'session-started' };
  await vi.waitFor(
    () => expect(e.cloud.activity).toContainEqual(expect.objectContaining(told)),
    soon,
  );
  const entry = z.looseObject({ what: z.string() });
  const stops = () =>
    e.cloud.activity.filter((given) => entry.parse(given).what === 'session-stopped');
  const stop = async (by: { post(message: object): Promise<void> }, id: unknown) => {
    await by.post({ type: 'kill', id });
    await vi.waitFor(() => expect(sessionsOf(e).map((s) => s.id)).not.toContain(id), soon);
  };
  // Their own, which is nobody else's business.
  await stop(allowed, second.sessionId);
  await stop(allowed, mine.sessionId);
  await vi.waitFor(
    () => expect(stops()).toMatchObject([{ session: mine.sessionId, who: guest.id }]),
    soon,
  );
  // The owner, in the app on the computer itself.
  await e.call('sessions.remove', { sessionId: answer.sessionId });
  await vi.waitFor(
    () =>
      expect(stops()).toMatchObject([
        { session: mine.sessionId, who: guest.id },
        { session: answer.sessionId, who: e.owner.id },
      ]),
    soon,
  );
}, 60000);

it('a damaged record of starts costs only what it held, not the next start', async () => {
  const e = await startEngine();
  const start = () =>
    e.call('sessions.create', { agentId: 'cli:claude', home: e.work, launchId: randomUUID() });
  await start();
  await e.restart(() =>
    writeFileSync(join(e.userData, 'network', 'starts', 'starts.sqlite'), 'damaged'),
  );
  expect(await start()).toMatchObject({ result: { sessionId: expect.any(String) } });
  expect(sessionsOf(e)).toHaveLength(2);
}, 35000);

it('leaving the network takes the Library copy along, stopping does not', async () => {
  const e = await startEngine();
  const { machine } = await e.join();
  const network = e.owner.network;
  const copy = join(
    e.userData,
    'library',
    createHash('sha256').update(e.owner.id).digest('hex'),
    'mirror.key',
  );
  const opened = () =>
    vi.waitFor(async () => {
      const mine = e.services().networkLibrary?.machine('local');
      expect(await mine?.().status({ network })).toMatchObject({ folders: [] });
    }, soon);
  await opened();
  // A letter that still waits, here and from a time in the network before this one.
  const store = (id: string) => join(e.userData, 'network', 'sessions', id, 'activity.sqlite');
  const former = randomUUID();
  mkdirSync(dirname(store(former)), { mode: 0o700 });
  cpSync(store(machine), store(former));
  const words = 'What the agent wrote';
  for (const id of [machine, former]) {
    const db = new DatabaseSync(store(id));
    db.prepare('INSERT INTO engine_sent VALUES(?,?,?,?,?,?)').run(
      randomUUID(),
      randomUUID(),
      '',
      JSON.stringify({ words }),
      '{"ok":true,"value":{"waiting":true}}',
      Date.now() + 60_000,
    );
    db.close();
  }
  const kept = (id: string) => readFileSync(store(id)).includes(words);
  await e.restart();
  expect(existsSync(copy)).toBe(true);
  await opened();
  expect([kept(machine), kept(former)]).toEqual([true, false]);
  expect(await e.call('network.leave', {})).toMatchObject({ result: { ok: true } });
  expect(existsSync(copy)).toBe(false);
  await vi.waitFor(() => expect(kept(machine)).toBe(false), soon);
}, 45000);
it('an owner and a controller can answer a request on another machine, a viewer cannot, and it closes for everyone', async () => {
  const e = await startEngine({ listen: true });
  const { client, machine, directory } = await e.join();
  const agent = await agentOf(e);
  const network = e.owner.network;
  const session = agent.session;
  const guests = (['view', 'control'] as const).map((level) => {
    const person = e.cloud.person(level);
    e.cloud.addMember(network, person.id);
    return {
      level,
      to: person.id,
      by: e.owner.id,
      network,
      agentsToo: false,
      on: { kind: 'session' as const, machine, session },
    };
  });
  e.cloud.setGrants(guests);
  const peers = await Promise.all(
    [client, ...(await Promise.all(guests.map((g) => e.cloud.device(g.to, 'client'))))].map(
      async (device) => {
        const peer = await workbench(e.cloud.connect(device), machine);
        await peer.post({ type: 'visible', ids: [session] });
        const state = () =>
          z
            .object({
              state: z.object({
                sessions: z.record(z.string(), z.unknown()),
                requests: z.object({
                  open: z.array(z.object({ id: z.string(), title: z.string() })),
                }),
              }),
            })
            .parse(peer.messages.findLast((m) => m.type === 'mcp:state')).state;
        await vi.waitFor(() => expect(Object.hasOwn(state().sessions, session)).toBe(true), soon);
        return { ...peer, open: () => state().requests.open };
      },
    ),
  );
  const [owner, viewer, controller] = peers;
  const status = async () =>
    (await directory()).sessions.find((row) => row.machine === machine && row.session === session)
      ?.state;
  for (const writer of [controller, owner]) {
    const title = writer === controller ? 'Controller?' : 'Owner?';
    const waiting = agent.call('request_input', { kind: 'confirm', title, wait_s: 60 });
    await vi.waitFor(() => {
      expect(controller.open()).toMatchObject([{ title }]);
      expect(owner.open()).toEqual(controller.open());
    }, soon);
    await vi.waitFor(async () => expect(await status()).toBe('needs_you'), soon);
    const requestId = owner.open()[0].id;
    const answer = { type: 'mcp:requestAnswer', requestId, answer: { outcome: 'approved' } };
    expect(viewer.open()).toEqual([]);
    const before = viewer.messages.length;
    await viewer.post({ ...answer, answer: { outcome: 'declined' } });
    await vi.waitFor(
      () =>
        expect(viewer.messages.slice(before)).toContainEqual({
          type: 'mcp:requestResult',
          requestId,
          result: {
            ok: false,
            reason: 'not_found',
            message: 'This request is no longer available.',
            request: null,
          },
        }),
      soon,
    );
    expect(owner.open()).toMatchObject([{ id: requestId }]);
    await writer.post(answer);
    await vi.waitFor(() => expect(owner.open()).toEqual([]), soon);
    expect(await waiting).toMatchObject({ structuredContent: { answer: { outcome: 'approved' } } });
    await vi.waitFor(() => {
      expect(writer.messages).toContainEqual(
        expect.objectContaining({
          type: 'mcp:requestResult',
          requestId,
          result: expect.objectContaining({ ok: true }),
        }),
      );
      for (const peer of peers) expect(peer.open()).toEqual([]);
    }, soon);
    await vi.waitFor(async () => expect(await status()).not.toBe('needs_you'), soon);
  }
}, 90000);
it('sends MCP state to a connected owner device and updates it after a start', async () => {
  const e = await startEngine({ listen: true });
  const { client, machine } = await e.join();
  const own = await workbench(e.cloud.connect(client), machine);
  // The engine opens the workbench only after its first authorized message.
  await own.post({ type: 'visible', ids: [] });
  const states = () => own.messages.filter((message) => message.type === 'mcp:state');
  await vi.waitFor(() => expect(states()).toHaveLength(1), soon);
  expect(states()[0]).toMatchObject({ state: { sessions: {} } });
  const agent = await agentOf(e);
  await vi.waitFor(
    () =>
      expect(states().at(-1)).toMatchObject({
        state: { sessions: { [agent.session]: { connected: true } } },
      }),
    soon,
  );
}, 45000);
it('serves permission calls and changes over the owner device channel without a Desktop window', async () => {
  const e = await startEngine({ listen: true });
  const { client, machine } = await e.join();
  const own = await workbench(e.cloud.connect(client), machine);
  const op = { op: 'native.get' };
  const initial = await own.ask('permissions', op);
  expect(initial).toMatchObject({
    ok: true,
    value: { ok: true, result: { op: 'native', sessions: {} } },
  });
  const agent = await agentOf(e);
  const current = await own.ask('permissions', op);
  const { rev } = z
    .object({ value: z.object({ result: z.object({ rev: z.string() }) }) })
    .parse(current).value.result;
  expect(current).toMatchObject({
    value: { result: { sessions: { [agent.session]: { generation: expect.any(Number) } } } },
  });
  await vi.waitFor(
    () =>
      expect(own.messages).toContainEqual(
        expect.objectContaining({
          type: 'permissions:changed',
          revs: expect.objectContaining({ native: rev }),
        }),
      ),
    soon,
  );
  const guest = e.cloud.person('Guest');
  const network = e.owner.network;
  e.cloud.addMember(network, guest.id);
  e.cloud.setGrants([
    {
      by: e.owner.id,
      network,
      to: guest.id,
      agentsToo: true,
      level: 'control-start',
      on: { kind: 'machine', id: machine },
    },
  ]);
  const other = await workbench(e.cloud.connect(await e.cloud.device(guest.id, 'client')), machine);
  expect(await other.ask('permissions', op)).toMatchObject({ ok: false, error: 'no_access' });
}, 45000);
it("gives the owner's Library while signed in, and types a setup command that nobody ran", async () => {
  const e = await startEngine();
  const library = () => e.services().networkLibrary;
  const mine = library()?.machine('local');
  expect(() => mine?.()).toThrow('Sign in to use Library.');
  const { client, machine, directory } = await e.join();
  const network = e.owner.network;
  await e.call('workbench.open', { client: 'window' });
  await vi.waitFor(
    async () => expect(await mine?.().status({ network })).toMatchObject({ folders: [] }),
    soon,
  );
  const status = { client: 'window', call: 'library.status', args: [{ network }] };
  expect(await e.call('workbench.call', status)).toMatchObject({ result: { folders: [] } });
  const agents = async () => {
    const here = (await directory()).machines.find((m) => m.id === machine);
    return here && 'agents' in here ? here.agents : [];
  };
  await vi.waitFor(async () => {
    const list = await agents();
    expect(list).toContainEqual(
      expect.objectContaining({ cli: 'cli:claude', version: expect.stringMatching(/^\d+\./) }),
    );
    expect(list).toContainEqual(expect.objectContaining({ cli: 'codex', firstMessage: false }));
  }, soon);

  const written = () =>
    e.fake.frames.map((frame) => Buffer.from(frame.payload).toString()).join('');
  const request = { cli: 'codex', step: 'login' };
  const asked = e.call('machine.setUp', request);
  const shell = await vi.waitFor(() => {
    const found = e.fake.terminals.find((t) => t.labels['conduit.session']);
    if (!found) throw Error('No shell yet');
    return found;
  }, soon);
  await vi.waitFor(
    () => {
      for (const channel of e.fake.channels) e.fake.send(channel, Buffer.from('$ '));
      if (!written().includes('codex login')) throw Error('Not typed yet');
    },
    { timeout: 15000, interval: 1000 },
  );
  expect(await asked).toEqual({
    result: { ok: true, value: { session: shell.labels['conduit.session'] } },
  });
  expect(written()).toContain('codex login --device-auth');
  expect(written()).not.toMatch(/device-auth[\r\n]/);

  const guest = e.cloud.person('Guest');
  e.cloud.addMember(network, guest.id);
  const grant = { by: e.owner.id, network, to: guest.id, agentsToo: false } as const;
  e.cloud.setGrants([{ ...grant, level: 'control-start', on: { kind: 'machine', id: machine } }]);
  const other = await workbench(e.cloud.connect(await e.cloud.device(guest.id, 'client')), machine);
  expect(await other.ask('machine.setUp', request)).toMatchObject({
    ok: false,
    error: 'no_access',
  });
  const own = await workbench(e.cloud.connect(client), machine);
  expect(await own.ask('machine.setUp', { ...request, cli: 'nothing' })).toMatchObject({
    value: { ok: false, error: 'invalid' },
  });
  expect(sessionsOf(e)).toHaveLength(1);

  // A sign-in code is on that screen, so it is only the owner's until it closes.
  const id = String(shell.labels['conduit.session']);
  const usual = await e.call('sessions.create', { agentId: 'cli:claude', home: e.work });
  const { sessionId: seen } = z
    .object({ result: z.object({ sessionId: z.string() }) })
    .parse(usual).result;
  expect(await e.call('sessions.start', { sessionId: seen })).toMatchObject({
    result: { ok: true },
  });
  const listed = async () => (await directory()).sessions.map((s) => s.session);
  const list = () =>
    e
      .services()
      .domain.agentSessions.list()
      .map((s) => s.id);
  const attach = async (peer: NetworkPeer, session: string) => {
    const channel = await vi.waitFor(() => peer.open(machine, 'terminal', session), soon);
    const got: string[] = [];
    const ended = vi.fn();
    channel.onMessage((body) => {
      got.push(JSON.parse(body).t);
    });
    channel.onClose(ended);
    // A refusal can close it before this has left.
    await channel.send(JSON.stringify({ t: 'attach', cols: 90, rows: 30 })).catch(() => {});
    await vi.waitFor(() => expect(got.length + ended.mock.calls.length).toBeGreaterThan(0), soon);
    return { got, ended };
  };
  const opens = (peer: NetworkPeer, session: string) =>
    vi.waitFor(async () => expect((await attach(peer, session)).got).toContain('snapshot'), {
      timeout: 15000,
      interval: 250,
    });
  for (const level of ['view', 'control'] as const) {
    const invited = e.cloud.person(level);
    e.cloud.addMember(network, invited.id);
    const all = { ...grant, to: invited.id, agentsToo: true, level } as const;
    e.cloud.setGrants([
      { ...all, on: { kind: 'machine', id: machine } },
      { ...all, on: { kind: 'session', machine, session: id } },
    ]);
    const peer = e.cloud.connect(await e.cloud.device(invited.id, 'client'));
    await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
    // They do reach the machine by now, so a refusal is about this terminal.
    await opens(peer, seen);
    const theirs = await workbench(peer, machine);
    // What a terminal's view tells by itself needs Control. It must not end what View does allow.
    await theirs.post({ type: 'term:facts', sessionId: seen, facts: {} });
    await theirs.post({ type: 'visible', ids: [id] });
    for (const [name, ...args] of [['machine.settings'], ['library.status', { network }]] as const)
      expect(await theirs.ask(name, ...args)).toMatchObject({ ok: false, error: 'no_access' });
    await theirs.post({ type: 'readDir', path: e.work });
    const answered = { type: 'dirEntries', path: e.work };
    await vi.waitFor(
      () => expect(theirs.messages).toContainEqual(expect.objectContaining(answered)),
      soon,
    );
    expect(theirs.closed).not.toHaveBeenCalled();
    const refused = await attach(peer, id);
    expect(refused.got).toEqual([]);
    expect(refused.ended).toHaveBeenCalledWith('no_access');
  }
  await vi.waitFor(async () => expect(await listed()).toEqual([seen]), soon);
  expect(list()).toEqual([seen]);
  // What the tools of this computer's own agents know of.
  const { rows } = e.services().mcp.configPort().sessionRules();
  expect(rows.map((row) => row.sessionId)).toEqual([seen]);
  const mineToo = e.cloud.connect(await e.cloud.device(e.owner.id, 'client'));
  await vi.waitFor(() => expect(mineToo.state()).toBe('online'), soon);
  await opens(mineToo, id);
  expect(await own.ask('library.status', { network })).toMatchObject({
    ok: true,
    value: { folders: [] },
  });
  // From another device as at the computer itself, with a folder found in the folder browser.
  writeFileSync(join(e.work, 'notes.md'), 'text');
  expect(await own.ask('library.folder', { network, root: e.work })).toMatchObject({
    ok: true,
    value: { files: expect.arrayContaining([`${basename(e.work)}/notes.md`]) },
  });
  expect(await own.ask('library.folder', { network, root: join(e.work, 'gone') })).toMatchObject({
    ok: false,
    error: 'not_found',
  });
  // Access can end while the shell starts, and then nothing may be typed for them.
  const count = sessionsOf(e).length;
  // The login terminal is still open and would be the answer again.
  const late = own
    .ask('machine.setUp', { ...request, step: 'install' })
    .catch(() => 'the channel closed');
  await vi.waitFor(() => expect(sessionsOf(e)).toHaveLength(count + 1), soon);
  await e.call('machine.change', { set: 'remoteAccess', to: false });
  await vi.waitFor(
    () => {
      for (const channel of e.fake.channels) e.fake.send(channel, Buffer.from('$ '));
      expect(sessionsOf(e)).toHaveLength(count);
    },
    { timeout: 15000, interval: 1000 },
  );
  expect(written()).not.toMatch(/openai\/codex|codex\/install/);
  await late;
  const old = library();
  if (!old) throw Error('No Library');
  const closed = vi.spyOn(old, 'close');
  await e.restart();
  expect(closed).toHaveBeenCalledOnce();
  expect(list()).toEqual([seen]);
}, 90000);

it.each(['full', 'lite'] as const)(
  'an agent starts one on another machine with Conduit %s, hears its report once, and both can write to each other',
  async (form) => {
    const first = await startEngine({ listen: true });
    const second = await startEngine({ listen: true, beside: first, form });
    const { machine: here, directory } = await first.join();
    const { machine: there } = await second.join();
    const lead = await agentOf(first);
    const answer = z.object({ structuredContent: z.looseObject({}) });
    const failure = z.object({
      error: z.object({ code: z.string(), reason: z.string().optional() }),
    });
    const use = async (agent: typeof lead, name: string, args: object) =>
      answer.parse(await agent.call(name, args)).structuredContent;
    await vi.waitFor(async () => {
      const { machines } = z
        .object({ machines: z.array(z.object({ machine_id: z.string() })) })
        .parse(await use(lead, 'list_machines', {}));
      expect(machines.map((m) => m.machine_id)).toContain(there);
    }, soon);
    expect(await lead.tools()).toEqual(
      expect.arrayContaining(['submit_worker_report', 'cancel_task']),
    );
    const start = {
      machine: there,
      path: second.work,
      agent: 'claude',
      message: 'Check the numbers',
      label: 'Checker',
      model: 'opus',
      requestId: randomUUID(),
      parentTask: 'none',
    };
    const secret = join(second.work, '.git');
    mkdirSync(secret);
    const terminal = { machine: there, command: 'sh' };
    for (const [tool, args] of Object.entries({
      open_session: { ...start, requestId: randomUUID() },
      open_terminal: terminal,
    })) {
      const denied = failure.parse(await use(lead, tool, { ...args, path: secret }));
      expect(denied.error.reason).toBe('no_access');
    }
    // The folder that was checked is the one it opens in, also when the link points elsewhere by then.
    const link = join(second.work, 'link');
    symlinkSync(second.work, link, 'junction');
    const shell = await use(lead, 'open_terminal', { ...terminal, path: link });
    const opening = second.fake.calls.findLast((c) => c.method === 'terminal.run');
    expect(opening?.params).toMatchObject({ cwd: realpathSync(second.work) });
    expect(shell).toMatchObject({ session_id: expect.any(String) });
    await use(lead, 'close_session', { session: `${shell.session_id}@${there}` });
    const missing = { ...start, path: join(second.work, 'gone'), requestId: randomUUID() };
    expect(failure.parse(await use(lead, 'open_session', missing)).error.code).toBe('not_found');
    const before = runsOf(second);
    const unknown = { ...start, model: 'no such model', requestId: randomUUID() };
    expect(failure.parse(await use(lead, 'open_session', unknown)).error).toMatchObject({
      code: 'invalid_args',
    });
    expect(runsOf(second)).toBe(before);
    const opened = z
      .object({ session_id: z.string(), task: z.string() })
      .parse(await use(lead, 'open_session', start));
    const run = second.fake.calls.findLast((c) => c.method === 'terminal.run');
    expect(JSON.stringify(run?.params)).toContain('"--model","opus"');
    expect(await use(lead, 'open_session', start)).toMatchObject(opened);
    const other = failure.parse(await use(lead, 'open_session', { ...start, message: 'Other' }));
    expect(other.error.reason).toBe('conflict');
    const worker = await connectAgent(second, opened.session_id);
    const from = { machine: here, session: lead.session };
    const to = { machine: there, session: worker.session };
    await vi.waitFor(async () => {
      const { sessions, connections } = await directory();
      expect(sessions.filter((s) => s.machine === there)).toMatchObject([
        { openedBy: from, turns: 0 },
      ]);
      expect(connections).toContainEqual(
        expect.objectContaining({ kind: 'leads', from, to, task: opened.task, state: 'active' }),
      );
    }, soon);
    const inbox = async (agent: typeof lead) =>
      z
        .object({ messages: z.array(z.object({ from: z.string(), body: z.string() })) })
        .parse(await use(agent, 'read_inbox', { unread_only: false })).messages;
    const brief = await inbox(worker);
    expect(brief).toMatchObject([
      { from: `${lead.session}@${here}`, body: expect.stringContaining('Check the numbers') },
    ]);

    const address = `${worker.session}@${there}`;
    expect(await use(lead, 'read_screen', { session: address })).toMatchObject({
      session: expect.stringMatching(`^${worker.session}@`),
      rows: expect.any(Array),
    });
    expect(await use(lead, 'send_input', { session: address, text: 'Go on' })).toMatchObject({
      sent_chars: 5,
    });
    const typed = second.fake.frames.map((frame) => Buffer.from(frame.payload).toString()).join('');
    expect(typed.split('Go on')).toHaveLength(2);
    const { agents } = z
      .object({ agents: z.array(z.object({ id: z.string() })) })
      .parse(await use(lead, 'list_agents', { machine: there }));
    expect(agents.map((a) => a.id)).toContain('cli:claude');
    const attached = first.work;
    expect(await use(lead, 'attach_folder', { session: address, path: attached })).toMatchObject({
      attached,
      session_id: worker.session,
    });
    const shortName = await use(lead, 'read_screen', { session: `claude-1@${there}` });
    expect(failure.parse(shortName).error.code).toBe('unknown_session');

    await use(worker, 'send_message', { to: [brief[0].from], body: 'Which year?' });
    await vi.waitFor(async () => expect(await inbox(lead)).toHaveLength(1), soon);
    const move = (parentId: string | null) =>
      second.call('sessions.reparent', { sessionIds: [worker.session], parentId });
    const parentThere = async () =>
      (await directory()).sessions.find((s) => s.session === worker.session)?.openedBy;
    // Its task from this parent is still open, so the person is asked first.
    expect(await move(null)).toEqual({
      result: { ok: false, reason: 'busy', busy: [worker.session] },
    });
    const report = { task: opened.task, text: 'All correct', requestId: randomUUID() };
    for (let i = 0; i < 2; i++)
      expect(await use(worker, 'submit_worker_report', report)).not.toHaveProperty('error');
    const heard = await inbox(lead);
    expect(heard.map((m) => m.from)).toEqual(Array(2).fill(`${worker.session}@${there}`));
    expect(heard.filter((m) => m.body.includes('All correct'))).toHaveLength(1);
    expect((await inbox(worker)).filter((m) => m.body.includes('All correct'))).toEqual([]);
    await vi.waitFor(
      async () =>
        expect((await directory()).connections).toContainEqual(
          expect.objectContaining({ task: opened.task, state: 'done' }),
        ),
      soon,
    );
    expect(await move(null)).toEqual({ result: { ok: true } });
    await vi.waitFor(async () => expect(await parentThere()).toBeNull(), soon);
    await vi.waitFor(
      async () =>
        expect((await inbox(lead)).map((m) => m.body)).toContainEqual(
          expect.stringContaining('is no longer your subagent'),
        ),
      soon,
    );
    expect(await move(qualify(here, lead.session))).toEqual({ result: { ok: true } });
    await vi.waitFor(async () => expect(await parentThere()).toEqual(from), soon);
    expect((await inbox(worker)).map((m) => m.body)).toContainEqual(
      expect.stringContaining(`Your parent is now ${lead.session}@${here}`),
    );
    const waiting = use(lead, 'wait_sessions', {
      sessions: [address],
      until: ['exited'],
      timeout_s: 30,
    });
    expect(await use(lead, 'close_session', { session: address })).toEqual({
      closed: worker.session,
    });
    expect(await waiting).toMatchObject({ fired: [{ session: address, condition: 'exited' }] });
    await vi.waitFor(async () => {
      const { sessions } = await directory();
      expect(sessions.filter((x) => x.machine === there)).toEqual([]);
    }, soon);
  },
  60_000,
);

it('an agent that opens one on its own machine with a task directs it, and both can write to each other', async () => {
  const engine = await startEngine({ listen: true });
  const { machine: here } = await engine.join();
  const lead = await agentOf(engine);
  const answer = z.object({ structuredContent: z.looseObject({}) });
  const use = async (agent: typeof lead, name: string, args: object) =>
    answer.parse(await agent.call(name, args)).structuredContent;
  const opened = z.object({ session_id: z.string(), task: z.string() }).parse(
    await use(lead, 'open_session', {
      path: engine.work,
      agent: 'claude',
      message: 'Check the numbers',
      requestId: randomUUID(),
      parentTask: 'none',
    }),
  );
  const worker = await connectAgent(engine, opened.session_id);
  const { sessions } = z
    .object({
      sessions: z.array(
        z.object({ handle: z.string(), session_id: z.string(), opened_by: z.string().nullable() }),
      ),
    })
    .parse(await use(worker, 'list_sessions', {}));
  const row = (id: string) => sessions.find((s) => s.session_id === id);
  expect(row(worker.session)?.opened_by).toBe(row(lead.session)?.handle);
  // Its reach is judged first, and no window is open here for the check that follows.
  expect(await use(lead, 'read_screen', { session: row(worker.session)?.handle })).toMatchObject({
    error: { code: 'window_not_ready' },
  });
  await use(lead, 'send_message', {
    to: [row(worker.session)?.handle],
    body: 'And the dates',
    requestId: randomUUID(),
    parentTask: 'none',
  });
  const { messages } = z
    .object({ messages: z.array(z.object({ from: z.string(), body: z.string() })) })
    .parse(await use(worker, 'read_inbox', {}));
  const fromParent = {
    from: row(lead.session)?.handle,
    body: expect.stringContaining('your parent (the agent that directs this session)'),
  };
  expect(messages).toMatchObject([fromParent, fromParent]);
  expect(
    await use(worker, 'send_message', { to: [`${lead.session}@${here}`], body: 'Which year?' }),
  ).toMatchObject({ recipients: [{ status: 'queued' }] });
}, 60_000);

it('another machine cannot speak as an agent here: its message is refused and never stored', async () => {
  const engine = await startEngine({ listen: true });
  const { machine: here } = await engine.join();
  const lead = await agentOf(engine);
  const victim = await agentOf(engine);
  const device = await engine.cloud.device(engine.owner.id, 'engine', 'Other');
  const peer = engine.cloud.connect(device);
  await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
  const say = async (from: { machine: string; session: string }, text: string) => {
    const channel = await vi.waitFor(() => peer.open(here, 'rpc', 'agent'), soon);
    const heard = vi.fn();
    channel.onMessage((body) => heard(JSON.parse(body)));
    channel.onClose((reason) => heard({ closed: reason }));
    const body = { tool: 'send_message', to: { machine: here, session: victim.session }, text };
    // Refusing closes the channel, which can end the send too.
    const sent = channel.send(JSON.stringify({ id: randomUUID(), from, task: null, body }));
    await Promise.allSettled([sent]);
    await vi.waitFor(() => expect(heard).toHaveBeenCalled(), soon);
    return heard.mock.calls[0][0];
  };
  const forged = await say({ machine: here, session: lead.session }, 'Forged order');
  expect(forged).toEqual({ closed: 'no_access' });
  // The same call under its own name arrives, so it was the name that was refused.
  const honest = { machine: device.id, session: lead.session };
  expect(await say(honest, 'Honest words')).toMatchObject({ ok: true });
  const inbox = z
    .object({
      structuredContent: z.object({
        messages: z.array(z.object({ from: z.string(), body: z.string() })),
      }),
    })
    .parse(await victim.call('read_inbox', { unread_only: false })).structuredContent.messages;
  expect(inbox).toEqual([
    { from: `${lead.session}@${device.id}`, body: expect.stringContaining('Honest words') },
  ]);
  await engine.services().core.persist();
  const folder = join(engine.userData, 'conduit-mcp');
  const stored = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'utf8'))
    .join('');
  expect(stored).toContain('Honest words');
  expect(stored).not.toContain('Forged order');
}, 60_000);

it("the owner changes an agent's folders from another device, and a guest with Control adds none", async () => {
  const e = await startEngine({ listen: true });
  const { machine } = await e.join();
  const { session } = await agentOf(e);
  const extra = join(e.userData, '..', `extra-${randomUUID()}`);
  mkdirSync(extra);
  onTestFinished(() => rmSync(extra, { recursive: true, force: true }));
  const guest = e.cloud.person('Guest');
  e.cloud.addMember(e.owner.network, guest.id);
  const on = { kind: 'session', machine, session } as const;
  e.cloud.setGrants([
    {
      by: e.owner.id,
      to: guest.id,
      network: e.owner.network,
      on,
      level: 'control',
      agentsToo: false,
    },
  ]);
  const clientOf = async (person: string) =>
    workbench(e.cloud.connect(await e.cloud.device(person, 'client')), machine);
  let last = 7000;
  const ask = async (client: Awaited<ReturnType<typeof clientOf>>, message: object) => {
    const requestId = ++last;
    await client.post({ ...message, sessionId: session, requestId });
    return vi.waitFor(() => {
      const answer = client.messages.find((m) => m.requestId === requestId);
      if (!answer) throw Error('No answer yet');
      return answer;
    }, soon);
  };
  const folders = () => {
    const row = sessionsOf(e).find(({ id }) => id === session);
    return row && { home: row.home, roots: row.roots };
  };
  const before = folders();
  const theirs = await clientOf(guest.id);
  for (const type of ['session:addRoot', 'session:setHome'])
    expect(await ask(theirs, { type, path: extra })).toMatchObject({ ok: false });
  expect(folders()).toEqual(before);

  const own = await clientOf(e.owner.id);
  const add = { type: 'session:addRoot', path: extra };
  expect(await ask(own, add)).toMatchObject({ type: 'session:opResult', ok: true });
  expect(folders()?.roots).toEqual([extra]);
  expect(await ask(own, add)).toMatchObject({ ok: false, reason: 'duplicate' });
  expect(await ask(own, { type: 'session:setHome', path: extra })).toMatchObject({ ok: true });
  expect(folders()).toEqual({ home: extra, roots: [before?.home] });
  const remove = { type: 'session:removeRoot', path: before?.home };
  expect(await ask(own, remove)).toMatchObject({ ok: true });
  expect(folders()).toEqual({ home: extra, roots: [] });
  // Locate for a folder that is gone: first the home, then an attached one.
  const [home, moved, attached] = ['home', 'moved', 'attached'].map((name) => join(extra, name));
  for (const folder of [home, moved, attached]) mkdirSync(folder);
  const locate = (path: string, to?: string) => ({ type: 'session:locateFolder', path, to });
  expect(await ask(theirs, locate(extra, home))).toMatchObject({ ok: false });
  expect(await ask(own, locate(extra))).toMatchObject({ ok: false, reason: 'server-unavailable' });
  expect(folders()).toEqual({ home: extra, roots: [] });
  for (let i = 0; i < 2; i++)
    expect(await ask(own, locate(extra, home))).toMatchObject({
      type: 'session:locateResult',
      ok: true,
      path: home,
    });
  expect(folders()).toEqual({ home, roots: [] });
  await ask(own, { type: 'session:addRoot', path: attached });
  rmSync(attached, { recursive: true });
  expect(await ask(own, locate(attached, join(extra, 'none')))).toMatchObject({
    ok: false,
    reason: 'not-found',
  });
  expect(await ask(own, locate(attached, moved))).toMatchObject({ ok: true });
  expect(folders()).toEqual({ home, roots: [moved] });
  // Control lets a guest type, but not arm a resume that would outlast their access.
  const autoResume = () => sessionsOf(e).find(({ id }) => id === session)?.autoResume;
  const resume = { type: 'timer:setSessionAutoResume', sessionId: session, mode: 'on' };
  theirs.messages.length = 0;
  await theirs.post(resume);
  await vi.waitFor(
    () => expect(theirs.messages).toContainEqual(expect.objectContaining({ type: 'error' })),
    soon,
  );
  expect(autoResume()).toBeUndefined();
  await own.post(resume);
  await vi.waitFor(() => expect(autoResume()).toBe('on'), soon);
  // The engine itself answers: this test agent takes no folders while it runs.
  const scope = await ask(own, { type: 'session:addDirsToAgent' });
  expect(scope).toMatchObject({ type: 'agentScope:result', sessionId: session });
  expect(scope.reason).not.toBe('noSession');
}, 60_000);

it('migrates saved links at startup and removes the matching machine when it connects', async () => {
  const first = await startEngine();
  const dir = join(first.userData, 'network');
  const guest = join(dir, 'guest-links.json');
  const old = join(dir, 'links.json');
  const name = 'Other computer';
  await first.restart(() => {
    writeFileSync(guest, '{');
    const link = {
      linkId: 'l-home',
      machineId: 'm-00000001',
      name,
      trust: 'own',
      addresses: [],
      capabilities: { messaging: true, monitor: true, drive: false },
      serverKey: 'old-key',
      createdAt: new Date().toISOString(),
      ownerKey: 'old-owner',
      ownerTransfer: null,
      transport: 'ssh',
      fingerprint: 'old',
      cert: 'old-cert',
      ssh: null,
      machine: {
        os:
          process.platform === 'darwin'
            ? 'macos'
            : process.platform === 'win32'
              ? 'windows'
              : 'linux',
        arch: process.platform === 'darwin' ? 'arm64' : 'x64',
        version: '1',
        mode: 'full',
        agents: [],
        enabled: true,
        survivesLogout: true,
      },
    };
    writeFileSync(old, JSON.stringify({ version: 3, links: [link], tombstones: [] }));
  });
  const open = () => first.call('workbench.open', { client: 'window' });
  const notice = () =>
    first.call('workbench.call', { client: 'window', call: 'linksReplaced.get', args: [] });
  await open();
  expect(existsSync(old)).toBe(false);
  expect(readFileSync(guest, 'utf8')).toBe('{');
  expect(await notice()).toMatchObject({
    result: { ok: true, value: { machines: [{ name }], unreadable: ['guest-links.json'] } },
  });
  await first.join();
  const second = await startEngine({ beside: first });
  await second.call('machine.change', { set: 'name', to: name });
  await second.join();
  await vi.waitFor(
    async () =>
      expect(await notice()).toMatchObject({
        result: { ok: true, value: { machines: [], unreadable: ['guest-links.json'] } },
      }),
    soon,
  );
  await first.call('workbench.call', {
    client: 'window',
    call: 'linksReplaced.dismiss',
    args: [null],
  });
  await first.restart();
  await open();
  expect(await notice()).toMatchObject({ result: { ok: true, value: null } });
  expect(readFileSync(guest, 'utf8')).toBe('{');
}, 45000);

it('keeps the links notice for the person who had it first, also while the Cloud is unreachable', async () => {
  const e = await startEngine();
  await e.join();
  const file = join(e.userData, 'network', 'links-replaced.json');
  const notice = { machines: [], people: [], rules: ['r'], undelivered: [], unreadable: [] };
  await e.restart(() => {
    writeFileSync(file, JSON.stringify(notice), { mode: 0o600 });
    e.cloud.fail('GET keys', 'cloud_unreachable');
  });
  await e.call('workbench.open', { client: 'window' });
  const get = () =>
    e.call('workbench.call', { client: 'window', call: 'linksReplaced.get', args: [] });
  const theirs = { result: { ok: true, value: notice } };
  const none = { result: { ok: true, value: null } };

  expect(await Promise.all([get(), get()])).toEqual([theirs, theirs]);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...notice, person: e.owner.id });

  e.cloud.fail('GET keys', null);
  await e.call('network.leave', {});
  expect(await get()).toEqual(none);
  await e.join(e.cloud.person('Next').id);
  expect(await get()).toEqual(none);
}, 45000);

it('signs out locally with a locked removal queue and does not replace the queue', async () => {
  const e = await startEngine();
  const file = join(e.userData, 'network', 'device', 'removals.sqlite');
  let locked: DatabaseSync | undefined;
  onTestFinished(() => locked?.close());
  await e.restart(() => {
    locked = new DatabaseSync(file);
    locked.exec('BEGIN EXCLUSIVE');
  });
  expect(await e.call('network.state', {})).toMatchObject({
    result: { ok: true, value: { state: 'refused', reason: 'removal_storage' } },
  });
  expect(await e.call('network.join', { origin: e.cloud.origin })).toMatchObject({
    result: { ok: false },
  });
  expect(e.services().core.snapshot()).toBeDefined();
  const key = join(e.userData, 'network', 'device', 'device.json');
  writeFileSync(key, '{', { mode: 0o600 });
  const copy = join(e.userData, 'library', createHash('sha256').update(e.owner.id).digest('hex'));
  mkdirSync(copy, { recursive: true, mode: 0o700 });
  writeFileSync(join(copy, 'library.sqlite'), 'damaged', { mode: 0o600 });
  const stores = [randomUUID(), randomUUID()].map((device) => {
    const dir = join(e.userData, 'network', 'sessions', device);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return join(dir, 'activity.sqlite');
  });
  for (const file of stores) {
    writeFileSync(file, '', { mode: 0o600 });
    const db = new DatabaseSync(file);
    db.exec(
      "CREATE TABLE engine_sent(body TEXT); INSERT INTO engine_sent VALUES('private letter')",
    );
    db.close();
  }
  expect(
    await e.call('network.leave', {
      expected: { origin: e.cloud.origin, person: randomUUID(), machine: randomUUID() },
    }),
  ).toMatchObject({ result: { ok: false } });
  expect(existsSync(key)).toBe(true);
  expect(await e.call('network.leave', {})).toMatchObject({ result: { ok: true } });
  expect(existsSync(key)).toBe(false);
  expect(existsSync(copy)).toBe(false);
  for (const file of stores) {
    const db = new DatabaseSync(file);
    try {
      expect(db.prepare('SELECT body FROM engine_sent').all()).toEqual([]);
    } finally {
      db.close();
    }
  }
  expect(await e.call('network.state', {})).toMatchObject({
    result: { value: { state: 'signed_out', removalFailed: true } },
  });
  expect(readdirSync(dirname(file)).filter((name) => name.includes('damaged'))).toEqual([]);
});

it('sets confirmed damage to the removal queue aside and accepts another enrollment', async () => {
  const e = await startEngine();
  const folder = join(e.userData, 'network', 'device');
  const queue = join(folder, 'removals.sqlite');
  await e.restart(() => writeFileSync(queue, 'damaged removal queue'));
  await vi.waitFor(async () => {
    expect(await e.call('network.state', {})).toMatchObject({
      result: { ok: true, value: { state: 'signed_out', removalFailed: true } },
    });
  }, soon);
  const saved = readdirSync(folder).filter((name) => name.endsWith('.damaged.sqlite'));
  expect(saved).toHaveLength(1);
  expect(readFileSync(join(folder, saved[0]), 'utf8')).toBe('damaged removal queue');
  expect(existsSync(join(folder, 'device.json'))).toBe(false);
  expect((await e.join()).machine).toEqual(expect.any(String));
}, 45000);

it('keeps a healthy membership and its data after replacing a damaged removal queue', async () => {
  const e = await startEngine();
  const { machine } = await e.join();
  const folder = join(e.userData, 'network', 'device');
  const key = join(folder, 'device.json');
  const copy = join(
    e.userData,
    'library',
    createHash('sha256').update(e.owner.id).digest('hex'),
    'mirror.key',
  );
  const store = join(e.userData, 'network', 'sessions', machine, 'activity.sqlite');
  await vi.waitFor(() => expect(existsSync(copy)).toBe(true), soon);
  const before = readFileSync(key);
  const mirror = readFileSync(copy);
  const letters = 'What the agent wrote';
  await e.restart(() => {
    writeFileSync(join(folder, 'removals.sqlite'), 'damaged removal queue');
    const db = new DatabaseSync(store);
    try {
      db.prepare('INSERT INTO engine_sent VALUES(?,?,?,?,?,?)').run(
        randomUUID(),
        randomUUID(),
        '',
        JSON.stringify({ letters }),
        '{"ok":true,"value":{"waiting":true}}',
        Date.now() + 60_000,
      );
    } finally {
      db.close();
    }
  });
  await vi.waitFor(async () => {
    expect(await e.call('network.state', {})).toMatchObject({
      result: { ok: true, value: { state: 'connected', machine } },
    });
  }, soon);
  expect(readFileSync(key)).toEqual(before);
  expect(readFileSync(copy)).toEqual(mirror);
  expect(readFileSync(store).includes(letters)).toBe(true);
}, 45000);

it('a pending removal keeps an offline Engine active even after restart', async () => {
  const e = await startEngine();
  await e.join();
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('offline'));
  onTestFinished(() => {
    fetch.mockRestore();
  });
  expect(await e.call('network.leave', {})).toMatchObject({ result: { ok: true } });
  expect(e.services().core.networkActive?.()).toBe(true);
  await e.restart();
  expect(e.services().core.networkActive?.()).toBe(true);
  expect(await e.call('network.state', {})).toMatchObject({
    result: { ok: true, value: { state: 'signed_out', removalPending: true } },
  });
});

it.runIf(process.platform === 'win32')(
  'repairs a loosened database folder and still refuses a loose file in it',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'conduit-loosened-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const open = () => openPrivateDatabase(dir, 'a.sqlite', 'test').close();
    open();
    letEveryoneRead(dir);
    open();
    expectPrivate(dir);
    const file = join(dir, 'a.sqlite');
    letEveryoneRead(file);
    letEveryoneRead(dir);
    expect(open).toThrow(UnsafePrivateStorage);
    expectPrivate(dir);
    expect(() => expectPrivate(file)).toThrow(UnsafePrivateStorage);
  },
  45000,
);

it('signs out and erases its Library and letters after owner permissions were loosened', async () => {
  const e = await startEngine();
  const { machine } = await e.join();
  const base = join(e.userData, 'network');
  const device = join(base, 'device');
  const dbDir = join(base, 'sessions', machine);
  const store = join(dbDir, 'activity.sqlite');
  const copy = join(e.userData, 'library', createHash('sha256').update(e.owner.id).digest('hex'));
  await vi.waitFor(() => expect(existsSync(copy)).toBe(true), soon);
  await e.restart(() => {
    letEveryoneRead(device);
    letEveryoneRead(dbDir);
    letEveryoneRead(join(device, 'device.json'));
    const db = new DatabaseSync(store);
    try {
      db.prepare('INSERT INTO engine_sent VALUES(?,?,?,?,?,?)').run(
        randomUUID(),
        randomUUID(),
        '',
        'kept in the outbox',
        '{"ok":true}',
        Date.now() + 60_000,
      );
    } finally {
      db.close();
    }
  });
  const answer = await e.call('network.leave', {});
  expect(answer).toMatchObject({ result: { ok: true } });
  expectPrivate(device);
  expectPrivate(dbDir);
  expect(existsSync(join(device, 'device.json'))).toBe(false);
  expect(existsSync(copy)).toBe(false);
  expect(readFileSync(store).includes('kept in the outbox')).toBe(false);
  expect((await e.join()).machine).not.toBe(machine);
  // Windows starts PowerShell about 45 times in here, and a slow start takes 2 seconds.
}, 90_000);

it.skipIf(process.platform === 'win32')(
  'sets a linked removal queue aside without opening its target',
  async () => {
    const e = await startEngine();
    const dir = join(e.userData, 'network', 'device');
    const queue = join(dir, 'removals.sqlite');
    const target = join(e.work, 'outside-queue');
    writeFileSync(target, 'outside the Engine profile', { mode: 0o600 });
    await e.restart(() => {
      renameSync(queue, join(e.work, 'unused-queue'));
      symlinkSync(target, queue);
    });
    await vi.waitFor(async () => {
      expect(await e.call('network.state', {})).toMatchObject({
        result: { value: { state: 'signed_out', removalFailed: true } },
      });
    }, soon);
    expect(readFileSync(target, 'utf8')).toBe('outside the Engine profile');
    expect(readdirSync(dir).filter((name) => name.endsWith('.damaged.sqlite'))).toHaveLength(1);
    expect((await e.join()).machine).toEqual(expect.any(String));
  },
  45000,
);

it.skipIf(process.platform === 'win32')(
  'reports keys left in an unsafe folder but still clears its Library',
  async () => {
    const e = await startEngine();
    await e.join();
    const device = join(e.userData, 'network', 'device');
    const saved = join(e.userData, 'network', 'saved-device');
    const copy = join(e.userData, 'library', createHash('sha256').update(e.owner.id).digest('hex'));
    await vi.waitFor(() => expect(existsSync(copy)).toBe(true), soon);
    await e.restart(() => {
      renameSync(device, saved);
      symlinkSync(saved, device, 'dir');
    });
    expect(await e.call('network.leave', {})).toMatchObject({
      result: { ok: false, remaining: ['keys'] },
    });
    expect(existsSync(copy)).toBe(false);
    expect(existsSync(join(saved, 'device.json'))).toBe(true);
    expect(await e.call('network.state', {})).toMatchObject({
      result: { value: { state: 'refused' } },
    });
  },
  45000,
);

it('repairs a loose queue mode without dropping its pending records', async () => {
  const e = await startEngine();
  const file = join(e.userData, 'network', 'device', 'removals.sqlite');
  const waiting = randomUUID();
  await e.restart(() => {
    const db = new DatabaseSync(file);
    db.prepare('INSERT INTO removals VALUES(?,?,?)').run('https://other.example', waiting, 'a.b.c');
    db.close();
    letEveryoneRead(file);
  });
  expect(await e.call('network.state', {})).toMatchObject({
    result: { ok: true, value: { state: 'signed_out' } },
  });
  expectPrivate(file);
  const db = new DatabaseSync(file);
  try {
    expect(db.prepare('SELECT device FROM removals').all()).toEqual([{ device: waiting }]);
  } finally {
    db.close();
  }
}, 45000);

it.each(['EMFILE', 'EACCES'])(
  'keeps the stored membership and retries a %s read until the Engine can connect',
  async (code) => {
    const e = await startEngine();
    const { machine } = await e.join();
    const file = join(e.userData, 'network', 'device', 'device.json');
    const original = keyStores.createEngineKeyStore;
    let attempts = 0;
    let readable = false;
    const spy = vi.spyOn(keyStores, 'createEngineKeyStore').mockImplementation((dir) => {
      const store = original(dir);
      return {
        ...store,
        membership() {
          if (!readable) {
            attempts++;
            const cause = Object.assign(Error('The key file cannot be read'), { code });
            throw code === 'EMFILE'
              ? cause
              : new keyStores.UnreadableDeviceKeys(cause.message, { cause });
          }
          return store.membership();
        },
      };
    });
    onTestFinished(() => {
      spy.mockRestore();
    });
    await e.restart();
    expect(await e.call('network.state', {})).toMatchObject({
      result: { value: { state: 'refused', reason: 'identity_storage' } },
    });
    await vi.waitFor(() => expect(attempts).toBeGreaterThanOrEqual(3), soon);
    expect(existsSync(file)).toBe(true);
    readable = true;
    await vi.waitFor(async () => {
      expect(await e.call('network.state', {})).toMatchObject({
        result: { value: { state: 'connected', machine } },
      });
    }, soon);
    expect(existsSync(file)).toBe(true);
    expect(await e.call('network.leave', { ifUnavailable: true })).toMatchObject({
      result: { ok: false, error: 'no_access' },
    });
    expect(existsSync(file)).toBe(true);
  },
  45000,
);

it("another person's agent never passes for the owner's own", async () => {
  const first = await startEngine();
  const { machine } = await first.join();
  const guest = first.cloud.person('Guest');
  first.cloud.addMember(first.owner.network, guest.id);
  const on = { kind: 'machine', id: machine } as const;
  const [by, to, { network }] = [first.owner.id, guest.id, first.owner];
  first.cloud.setGrants([{ by, to, network, on, level: 'control-start', agentsToo: true }]);
  const second = await startEngine({
    listen: true,
    beside: { cloud: first.cloud, owner: guest },
  });
  await second.join(guest.id);
  const agent = await agentOf(second);
  const terminal = { machine, path: first.work, command: 'sh' };
  await vi.waitFor(
    async () =>
      expect(await agent.call('open_terminal', terminal)).toMatchObject({
        structuredContent: { session_id: expect.any(String) },
      }),
    soon,
  );
  await first.services().core.persist();
  const folder = join(first.userData, 'conduit-mcp');
  const files = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith('.jsonl'))
    .map((f) => readFileSync(join(f.parentPath, f.name), 'utf8'));
  expect(files.join('')).toContain('"trust":"other"');
  expect(files.join('')).not.toContain('"trust":"own"');
}, 45_000);

it('settles a waiting move when its parent closes and when a question ends, also signed out', async () => {
  const e = await startEngine({ listen: true });
  const [first, second, last, worker] = [
    await agentOf(e),
    await agentOf(e),
    await agentOf(e),
    await agentOf(e),
  ];
  const move = (parentId: string, when?: 'finished') =>
    e.call('sessions.reparent', {
      sessionIds: [worker.session],
      parentId,
      ...(when && { when }),
    });
  const row = () => sessionsOf(e).find(({ id }) => id === worker.session);
  const question = z
    .object({ structuredContent: z.object({ request_id: z.string() }) })
    .parse(
      await worker.call('request_input', { kind: 'confirm', title: 'Ship it?', wait_s: 0 }),
    ).structuredContent;
  // Moves go through until the engine has heard of the question.
  let next = first.session;
  await vi.waitFor(async () => {
    const answer = await move(next);
    if (row()?.treeParentId !== next)
      return expect(answer).toMatchObject({ result: { ok: false } });
    next = next === first.session ? second.session : first.session;
    throw Error('Not busy yet');
  }, soon);
  const parent = row()?.treeParentId;
  await move(next, 'finished');
  await e.call('sessions.remove', { sessionId: next });
  await vi.waitFor(() => expect(row()?.pendingParent).toMatchObject({ ended: true }), soon);
  await move(last.session, 'finished');
  expect(row()?.treeParentId).toBe(parent);
  await worker.call('withdraw_request', question);
  await vi.waitFor(() => expect(row()?.treeParentId).toBe(last.session), soon);
}, 60000);

it('tells a lead once when its worker goes offline and once when it comes back', async () => {
  const first = await startEngine({ listen: true });
  const second = await startEngine({ listen: true, beside: first });
  const { machine: here, directory } = await first.join();
  const { machine } = await second.join();
  const lead = await agentOf(first);
  const response = z.object({ structuredContent: z.looseObject({}) });
  const use = async (name: string, args: object) =>
    response.parse(await lead.call(name, args)).structuredContent;
  await vi.waitFor(async () => {
    expect(await use('list_machines', {})).toMatchObject({
      machines: expect.arrayContaining([expect.objectContaining({ machine_id: machine })]),
    });
  }, soon);
  const worker = z.object({ session_id: z.string(), task: z.string() }).parse(
    await use('open_session', {
      machine,
      path: second.work,
      agent: 'claude',
      message: 'Check the numbers',
      label: 'Checker',
      model: 'opus',
      requestId: randomUUID(),
      parentTask: 'none',
    }),
  );
  await vi.waitFor(async () => {
    expect((await directory()).connections).toContainEqual(
      expect.objectContaining({
        task: worker.task,
        state: 'active',
      }),
    );
  }, soon);
  // Each engine has just started one agent, and the one there says so through the Cloud.
  const has = { processors: cpus().length, load: { agents_starting: 1 } };
  await vi.waitFor(
    async () =>
      expect(await use('list_machines', {})).toMatchObject({
        machines: [{ machine_id: machine, ...has }],
        this_machine: { machine_id: here, sessions: 1, ...has },
        freest: expect.any(String),
      }),
    soon,
  );
  const notices = async () =>
    z
      .object({
        messages: z.array(z.object({ body: z.string() })),
      })
      .parse(await use('read_inbox', { unread_only: false }))
      .messages.map((m) => m.body);
  await second.restart(async () => {
    first.cloud.expirePresence(machine);
    expect((await directory()).machines.find((entry) => entry.id === machine)).toMatchObject({
      online: false,
    });
    await vi.waitFor(
      async () => expect(await notices()).toEqual([expect.stringContaining('is offline')]),
      soon,
    );
  });
  await vi.waitFor(
    async () =>
      expect(await notices()).toEqual(
        expect.arrayContaining([
          expect.stringContaining('is offline'),
          expect.stringContaining('is back online'),
        ]),
      ),
    soon,
  );
  expect(await notices()).toHaveLength(2);
}, 90000);

it('keeps legacy stores closed after a failed migration', async () => {
  const e = await startEngine();
  const dir = join(e.userData, 'network');
  const guest = join(dir, 'guest-links.json');
  await e.restart(() => {
    mkdirSync(join(dir, 'links-replaced.json'));
    writeFileSync(guest, '{broken');
  });
  expect(readFileSync(guest, 'utf8')).toBe('{broken');
  expect(existsSync(join(dir, 'guest-links.corrupt.json'))).toBe(false);
});
it('does not open a retired outbox even when its contents cannot be read', async () => {
  const e = await startEngine();
  const outbox = join(e.userData, 'network', 'outbox.json');
  await e.restart(() => mkdirSync(outbox));
  expect(e.services().core.snapshot()).toBeDefined();
  expect(readdirSync(outbox)).toEqual([]);
});

it('keeps a letter to the owner private and lets the owner reply from another device', async () => {
  const e = await startEngine({ listen: true });
  const { client, machine, directory } = await e.join();
  const agent = await agentOf(e);
  const guest = e.cloud.person('Controller');
  const { network } = e.owner;
  const { session } = agent;
  e.cloud.addMember(network, guest.id);
  e.cloud.setGrants([
    {
      by: e.owner.id,
      network,
      to: guest.id,
      agentsToo: false,
      level: 'control',
      on: { kind: 'session', machine, session },
    },
  ]);
  const own = await workbench(e.cloud.connect(client), machine);
  const other = await workbench(e.cloud.connect(await e.cloud.device(guest.id, 'client')), machine);
  const state = (peer: typeof own) =>
    z
      .object({
        state: z.object({
          sessions: z.record(z.string(), z.unknown()),
          waitingAsks: z.number(),
          requests: z.object({
            open: z.array(z.object({ id: z.string(), body: z.string(), source: z.string() })),
          }),
        }),
      })
      .parse(peer.messages.findLast((m) => m.type === 'mcp:state')).state;
  for (const peer of [own, other]) {
    await peer.post({ type: 'visible', ids: [session] });
    await vi.waitFor(() => expect(Object.hasOwn(state(peer).sessions, session)).toBe(true), soon);
  }
  const body = 'Which branch do you prefer?';
  await agent.call('send_message', { to: ['you'], body, kind: 'question' });
  const requestId = await vi.waitFor(() => {
    const requests = state(own).requests.open;
    expect(requests).toMatchObject([{ body, source: 'message' }]);
    return requests[0].id;
  }, soon);
  await other.post({
    type: 'mcp:requestAnswer',
    requestId,
    answer: { outcome: 'answered', text: 'Do not deliver this' },
  });
  await vi.waitFor(
    () =>
      expect(other.messages).toContainEqual(
        expect.objectContaining({
          type: 'mcp:requestResult',
          requestId,
          result: expect.objectContaining({ ok: false }),
        }),
      ),
    soon,
  );
  expect(state(other).requests.open).toEqual([]);
  expect(state(other).waitingAsks).toBe(0);
  expect(
    (await directory()).sessions.find((row) => row.machine === machine && row.session === session)
      ?.state,
  ).not.toBe('needs_you');
  expect(state(own).requests.open).toMatchObject([{ id: requestId }]);
  await own.post({
    type: 'mcp:requestAnswer',
    requestId,
    answer: { outcome: 'answered', text: 'Use main' },
  });
  await vi.waitFor(
    () =>
      expect(own.messages).toContainEqual(
        expect.objectContaining({
          type: 'mcp:requestResult',
          requestId,
          result: expect.objectContaining({ ok: true }),
        }),
      ),
    soon,
  );
  await vi.waitFor(() => expect(state(own).requests.open).toEqual([]), soon);
  expect(await agent.call('read_inbox', {})).toMatchObject({
    structuredContent: { messages: [{ from: 'you', body: expect.stringContaining('Use main') }] },
  });
}, 45000);

it.each(['Keep', 'Stop'] as const)(
  'asks once about a removed person’s running agents and honors %s after a restart',
  async (choice) => {
    const e = await startEngine({ listen: true });
    const { client, machine, directory } = await e.join();
    const guest = e.cloud.person('Sam');
    const { network } = e.owner;
    e.cloud.addMember(network, guest.id);
    e.cloud.addMember(guest.network, e.owner.id);
    const on = { kind: 'machine' as const, id: machine };
    const shared = {
      by: e.owner.id,
      to: guest.id,
      agentsToo: false,
      level: 'control-start' as const,
      on,
    };
    const carried = { ...shared, network: guest.network, id: randomUUID(), at: Date.now() };
    e.cloud.setGrants([{ ...shared, network }, carried]);
    const guestSignIn = await e.signIn(guest.id);
    const peer = e.cloud.connect(guestSignIn.client);
    const guestRows = async () =>
      (await guestSignIn.directory()).sessions
        .filter((row) => row.machine === machine)
        .map((row) => row.session);

    const other = await workbench(peer, machine);
    const rename = async (client: typeof other, id: string, name: string, requestId: number) => {
      await client.post({ type: 'rename', id, name, requestId });
      return vi.waitFor(() => {
        const result = client.messages.find(
          (m) => m.type === 'session:opResult' && m.requestId === requestId,
        );
        if (!result) throw Error('No result');
        return result;
      }, soon);
    };
    const ids: string[] = [];
    for (const name of ['First agent', 'Second agent', 'Third agent']) {
      const result = await other.start({ path: e.work, agentId: 'claude', launchId: randomUUID() });
      const id = z.string().parse(result.sessionId);
      ids.push(id);
      expect(await rename(other, id, name, ids.length)).toMatchObject({ ok: true });
    }
    await other.post({ type: 'duplicate', id: ids[0] });
    const copy = await vi.waitFor(() => {
      const copied = sessionsOf(e).find(({ id }) => !ids.includes(id));
      if (!copied?.runtime.generation) throw Error('The copy is not running');
      return copied.id;
    }, soon);
    ids.push(copy);
    expect(await rename(other, copy, 'Copied agent', 11)).toMatchObject({ ok: true });
    await vi.waitFor(
      async () => expect(await guestRows()).toEqual(expect.arrayContaining(ids)),
      soon,
    );
    const requests = () =>
      e
        .services()
        .core.snapshot()
        .mcp.requests.open.filter((r) => r.kind === 'choose');
    expect(requests()).toEqual([]);
    const firstNetworkHasGuest = async () =>
      (await directory()).people
        .find((person) => person.id === guest.id)
        ?.roles.some((role) => role.network === network);
    await vi.waitFor(async () => expect(await firstNetworkHasGuest()).toBe(true), soon);
    e.cloud.suspendMember(network, guest.id);
    await vi.waitFor(async () => expect(await firstNetworkHasGuest()).toBe(false), soon);
    expect(await rename(other, ids[1], 'Suspended member’s agent', 7)).toMatchObject({ ok: true });
    expect(requests()).toEqual([]);
    e.cloud.signMemberships(false);
    const { api } = await e.signIn();
    if (choice === 'Keep') {
      await vi.waitFor(async () => {
        expect(e.cloud.activity).toContainEqual(
          expect.objectContaining({
            what: 'session-started',
            who: guest.id,
            machine,
            session: copy,
          }),
        );
      }, soon);
    }
    expect(
      await api.call('DELETE networks/:id/people/:person', {
        params: { id: network, person: guest.id },
      }),
    ).toMatchObject({ ok: true });
    expect(await rename(other, ids[1], 'Legacy snapshot agent', 8)).toMatchObject({ ok: true });
    expect(requests()).toEqual([]);
    e.cloud.signMemberships(true);
    await vi.waitFor(() => {
      expect(requests()).toMatchObject([
        { title: expect.stringContaining('Sam'), options: [{ label: 'Keep' }, { label: 'Stop' }] },
      ]);
    }, soon);
    expect(sessionsOf(e).map((s) => s.id)).toEqual(expect.arrayContaining(ids));
    await vi.waitFor(async () => expect(await guestRows()).toEqual([]), soon);
    expect((await directory()).sessions.filter((row) => ids.includes(row.session))).toHaveLength(
      ids.length,
    );
    const afterDeparture = await workbench(peer, machine);
    expect(await rename(afterDeparture, ids[1], 'Must stay unchanged', 4)).toMatchObject({
      ok: false,
    });
    let request = requests()[0];
    const ended = sessionsOf(e).find((s) => s.id === ids[0])?.name;
    if (!ended) throw Error('Missing session to end');
    for (const session of sessionsOf(e)) expect(request.body).toContain(session.name);

    await e.call('sessions.remove', { sessionId: ids[0] });
    await vi.waitFor(
      () =>
        expect(requests()).toMatchObject([
          { id: request.id, body: expect.not.stringContaining(ended) },
        ]),
      soon,
    );
    await e.restart();
    await vi.waitFor(() => expect(requests()).toMatchObject([{ id: request.id }]), soon);
    if (choice === 'Keep') {
      for (const session of ids.slice(1)) await e.services().runtime.kill(session);
      await vi.waitFor(() => expect(requests()).toEqual([]), soon);
      expect(
        await e.call('sessions.relaunch', { sessionIds: ids.slice(1), background: true }),
      ).toMatchObject({ result: { relaunched: ids.slice(1) } });
      const previous = request.id;
      await vi.waitFor(() => {
        expect(requests()).toHaveLength(1);
        expect(requests()[0].id).not.toBe(previous);
        expect(requests()[0].body).toContain('Copied agent');
      }, soon);
      request = requests()[0];
    }
    const back = await workbench(peer, machine);
    expect(await rename(back, ids[1], 'Still unchanged', 5)).toMatchObject({ ok: false });
    e.cloud.addMember(network, guest.id);
    e.cloud.setGrants([
      carried,
      { ...shared, network, level: 'view', on: { kind: 'session', machine, session: ids[1] } },
    ]);
    // An invitation and a fresh View grant do not restore the old machine's Control.
    await vi.waitFor(async () => expect(await guestRows()).toEqual([ids[1]]), soon);
    const sharedAgain = await workbench(peer, machine);
    await sharedAgain.post({ type: 'visible', ids: [ids[1]] });
    const seen = () =>
      z
        .object({ state: z.object({ sessions: z.record(z.string(), z.unknown()) }) })
        .parse(sharedAgain.messages.findLast((m) => m.type === 'mcp:state')).state.sessions;
    await vi.waitFor(() => expect(Object.keys(seen())).toEqual([ids[1]]), soon);
    expect(await rename(sharedAgain, ids[1], 'Still only View', 6)).toMatchObject({ ok: false });
    const own = await workbench(e.cloud.connect(client), machine);
    await own.post({ type: 'visible', ids: [] });
    await own.post({
      type: 'mcp:requestAnswer',
      requestId: request.id,
      answer: { outcome: 'chosen', values: [choice] },
    });
    await vi.waitFor(() => expect(requests()).toEqual([]), soon);
    await vi.waitFor(() => {
      const active = sessionsOf(e)
        .map((s) => s.id)
        .filter((id) => ids.includes(id));
      expect(active.toSorted()).toEqual(choice === 'Keep' ? ids.slice(1).toSorted() : []);
    }, soon);
    if (choice === 'Keep') {
      const file = join(e.userData, 'conduit-mcp', 'requests.json');
      await e.restart(() => {
        const saved = z
          .looseObject({ requests: z.array(z.looseObject({ id: z.string() })) })
          .parse(JSON.parse(readFileSync(file, 'utf8')));
        expect(saved.requests.some((row) => row.id === request.id)).toBe(true);
        writeFileSync(
          file,
          JSON.stringify({
            ...saved,
            requests: saved.requests.filter((row) => row.id !== request.id),
          }),
        );
      });
      const later = await workbench(e.cloud.connect(client), machine);
      await later.post({ type: 'visible', ids: [] });
      await vi.waitFor(
        () =>
          expect(later.messages).toContainEqual(
            expect.objectContaining({
              type: 'mcp:state',
              state: expect.objectContaining({
                requests: expect.objectContaining({ open: [] }),
              }),
            }),
          ),
        soon,
      );
      expect(sessionsOf(e).map((row) => row.id)).toEqual(expect.arrayContaining(ids.slice(1)));
    }
  },
  90000,
);

it('restarts a running guest session only with Control and start over the workbench channel', async () => {
  const e = await startEngine({ listen: true });
  const { machine } = await e.join();
  const agent = await agentOf(e);
  const current = () => sessionsOf(e).find((row) => row.id === agent.session)?.runtime.generation;
  const before = current();
  expect(before).toBeGreaterThan(0);
  const guest = e.cloud.person('Guest');
  e.cloud.addMember(e.owner.network, guest.id);
  const grant = (level: 'control' | 'control-start') =>
    e.cloud.setGrants([
      {
        by: e.owner.id,
        network: e.owner.network,
        to: guest.id,
        agentsToo: false,
        level,
        on: { kind: 'machine', id: machine },
      },
    ]);
  grant('control');
  const peer = e.cloud.connect(await e.cloud.device(guest.id, 'client'));
  const client = await workbench(peer, machine);
  const request = {
    type: 'session:restart',
    sessionId: agent.session,
    expectedGeneration: before,
    requestId: 81,
  };
  await client.post(request);
  await vi.waitFor(
    () =>
      expect(client.messages).toContainEqual(
        expect.objectContaining({
          type: 'agentScope:result',
          sessionId: agent.session,
          requestId: 81,
          ok: false,
        }),
      ),
    soon,
  );
  expect(current()).toBe(before);

  grant('control-start');
  await vi.waitFor(async () => {
    await client.post({ ...request, requestId: 82 });
    expect(client.messages).toContainEqual(
      expect.objectContaining({
        type: 'agentScope:result',
        requestId: 82,
        ok: true,
      }),
    );
  }, soon);
  expect(current()).toBeGreaterThan(before ?? 0);
}, 45000);

it('keeps a timer from the owner’s second device when this engine signs out', async () => {
  const e = await startEngine({ listen: true });
  const { machine, client } = await e.join();
  const agent = await agentOf(e);
  const own = await workbench(e.cloud.connect(client), machine);
  const message = 'Still scheduled after sign-out';
  await own.post({
    type: 'timer:set',
    schedule: {
      sessionId: agent.session,
      message,
      trigger: { kind: 'in', delayMs: 60000 },
    },
  });
  const schedules = () => e.services().core.snapshot().timers.schedules;
  await vi.waitFor(
    () => expect(schedules()).toContainEqual(expect.objectContaining({ message, state: 'armed' })),
    soon,
  );
  expect(await e.call('network.leave', {})).toMatchObject({ result: { ok: true } });
  expect(schedules()).toContainEqual(expect.objectContaining({ message, state: 'armed' }));
  await e.call('timers.test', { op: 'advance', ms: 61000 });
  await vi.waitFor(() => {
    expect(schedules()).toContainEqual(
      expect.objectContaining({
        message,
        state: 'done',
        lastFire: expect.objectContaining({ delivered: true }),
      }),
    );
  }, soon);
}, 45000);

it('the owner answers what a session shows about its setup and its launch from another device', async () => {
  const e = await startEngine({ listen: true });
  const { machine } = await e.join();
  const { session } = await agentOf(e);
  const own = await workbench(e.cloud.connect(await e.cloud.device(e.owner.id, 'client')), machine);
  await own.post({ type: 'session:dismissAgentScope', sessionId: session });
  await own.post({ type: 'session:discardLaunch', sessionId: session });
  // Answered after both, so whatever they were told is here too.
  await own.post({ type: 'rename', id: session, name: 'answered', requestId: 1 });
  await vi.waitFor(
    () => expect(own.messages).toContainEqual(expect.objectContaining({ requestId: 1, ok: true })),
    soon,
  );
  expect(own.messages.filter(({ type }) => type === 'error')).toEqual([]);
});
