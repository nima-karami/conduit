import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PlanWatcher } from '@conduit/node-support/workbench/plan-watcher';
import {
  type LibraryCopyCalls,
  type LibraryMachineCalls,
  libraryMachineRequests,
} from '@conduit/workspace/contracts/client-host';
import type { PendingAsk } from '@conduit/workspace/contracts/server-protocol';
import { parsePreviewUrl } from '@conduit/workspace/preview-url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeConfigDeps } from './config/config-deps.fake';
import type { FolderRunner } from './folders/folder-runner';
import { createWorkbenchModule, type WorkbenchDeps } from './module';

vi.mock('node:fs/promises', { spy: true });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'conduit-workbench-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Setup = { e2e?: boolean; allowed?: boolean; library?: WorkbenchDeps['library'] };
function setup({ e2e = false, allowed = false, library = null }: Setup = {}) {
  const signals: AbortSignal[] = [];
  const run = vi.fn<FolderRunner['run']>(async (_request, options) => {
    if (options.signal) signals.push(options.signal);
    return { ok: false, error: 'not-found' };
  });
  const close = vi.fn();
  const log = { info: vi.fn(), warn: vi.fn() };
  const emit = vi.fn<WorkbenchDeps['emit']>(async () => true);
  const trash = vi.fn(async () => {});
  const config = fakeConfigDeps();
  const module = createWorkbenchModule({
    e2e,
    access: allowed
      ? {
          decide: () => ({ ok: true, files: 'filtered' }),
          apply: async () => ({ ok: true, value: undefined }),
          onChanged: () => () => {},
        }
      : null,
    machine: () => (allowed ? 'm' : null),
    person: async () => null,
    sessions: {
      running: () => ['a', 'b', 'c'],
      all: () => ['a', 'b', 'c', 'ended'],
      roots: (id) => (id === 'c' ? ['/other'] : ['/w/site/', '/w/lib']),
      space: () => null,
    },
    shown: () => ({ sessions: [], agents: [], projects: [] }),
    userData: dir,
    serverDir: dir,
    log,
    runner: { run, close },
    emit,
    trash,
    suspect: vi.fn(),
    editSession: vi.fn(),
    projectOfSpace: async () => null,
    answerAsk: vi.fn(),
    askTargets: () => [],
    mcpState: null,
    permissions: { run: vi.fn(), subscribe: () => () => {} },
    config: config.deps,
    library,
  });
  const call = (method: string, params: unknown, connection = 1) =>
    module.handle(`workbench.${method}`, params, connection);
  return { module, call, run, close, signals, emit, trash, log, config };
}
const list = { client: 'w1', call: 'folders.list', args: [{ path: '/x', hidden: false }] };

it("leaves other modules' methods alone", () => {
  expect(setup().module.handle('library.get', {}, 1)).toBeNull();
});

it('answers a folder call from an open window', async () => {
  const { call } = setup();
  await call('open', { client: 'w1' });
  expect(await call('call', list)).toEqual({ ok: false, error: 'not-found' });
});

it('refuses a window that is not open on that connection', async () => {
  const { call, run } = setup();
  await call('open', { client: 'w1' });
  await expect(call('call', list, 2)).rejects.toMatchObject({ kind: 'not_found' });
  await call('close', { client: 'w1' });
  await expect(call('call', list)).rejects.toMatchObject({ kind: 'not_found' });
  expect(run).not.toHaveBeenCalled();
});

it.each([
  ['an unknown call', { ...list, call: 'folders.toString' }],
  ['an unknown group', { ...list, call: 'constructor' }],
  ['a wrong argument', { ...list, args: [{ path: 1, hidden: false }] }],
  ['an extra argument', { ...list, args: [...list.args, {}] }],
  ['an extra key', { ...list, args: [{ path: null, hidden: false, files: 'owner' }] }],
])('refuses %s as invalid', async (_, params) => {
  const { call, run } = setup();
  await call('open', { client: 'w1' });
  await expect(call('call', params)).rejects.toMatchObject({ kind: 'invalid' });
  expect(run).not.toHaveBeenCalled();
});

it('counts agents in the folders of running sessions only', async () => {
  const { call, run } = setup();
  await call('open', { client: 'w1' });
  await call('call', { client: 'w1', call: 'folders.details', args: [{ paths: ['/w/site'] }] });
  expect(run.mock.calls[0][0]).toMatchObject({
    running: [['/w/site/', '/w/lib'], ['/w/site/', '/w/lib'], ['/other']],
  });
});

it('refuses everyone but this computer while there is no access check', async () => {
  const { module, run } = setup();
  for (const via of ['client', 'agent'] as const) {
    const who =
      via === 'client'
        ? { person: 'ana', device: 'd', via }
        : { person: 'ana', device: 'd', via, session: 's' };
    expect(await module.folders(who).list({ path: null, hidden: false })).toEqual({
      ok: false,
      error: 'denied',
    });
  }
  expect(run).not.toHaveBeenCalled();
});

it("puts a folder an agent started in on the owner's recent list", async () => {
  const { module, call, run } = setup();
  run.mockResolvedValue({ ok: true, value: ['/w/site'] });
  module.folderUsed(null, '/w/site');
  await call('open', { client: 'w1' });
  expect(await call('call', { client: 'w1', call: 'folders.recent', args: [] })).toEqual({
    ok: true,
    value: { last: '/w/site', recent: ['/w/site'] },
  });
});

it('ends the work of a window that closes and of a connection that drops', async () => {
  const { module, call, signals } = setup();
  for (const [client, connection] of [
    ['w1', 1],
    ['w2', 1],
    ['w3', 2],
  ] as const) {
    await call('open', { client }, connection);
    await call('call', { ...list, client }, connection);
  }
  await call('close', { client: 'w1' });
  expect(signals.map((s) => s.aborted)).toEqual([true, false, false]);
  module.connectionClosed(1);
  expect(signals.map((s) => s.aborted)).toEqual([true, true, false]);
});

it('ends its processes when the engine closes', async () => {
  const { module, close } = setup();
  await module.close();
  expect(close).toHaveBeenCalledOnce();
});

const visitor = { person: 'p', device: 'd', via: 'client' } as const;
it.each([
  ['not-found', 'not_found'],
  ['not-a-folder', 'invalid'],
  ['denied', 'no_access'],
  ['blocked', 'no_access'],
  ['timeout', 'timeout'],
] as const)('says why a folder does not open: %s', async (error, code) => {
  const { module, run } = setup({ allowed: true });
  run.mockResolvedValueOnce({ ok: false, error });
  expect(await module.openFolder(visitor, '/x')).toEqual({ ok: false, error: code });
});

it('gives the real path of a folder a person may use, and asks for it as that person', async () => {
  const { module, run } = setup({ allowed: true });
  const value = {
    path: '/real',
    parent: '/',
    home: '/h',
    roots: [],
    entries: [],
    truncated: false,
  };
  run.mockResolvedValueOnce({ ok: true, value });
  expect(await module.openFolder(visitor, '/link')).toEqual({ ok: true, value: '/real' });
  expect(run.mock.calls[0][0]).toMatchObject({ op: 'list', path: '/link', files: 'filtered' });
});

it('opens no folder for a person without access, and reads nothing', async () => {
  const { module, run } = setup();
  expect(await module.openFolder(visitor, '/x')).toEqual({ ok: false, error: 'no_access' });
  expect(await module.openFolder(visitor, '')).toEqual({ ok: false, error: 'invalid' });
  expect(run).not.toHaveBeenCalled();
});

const sentTo = (emit: ReturnType<typeof setup>['emit'], connection: number) =>
  emit.mock.calls.filter(([to]) => to === connection).map(([, ...event]) => event);

it('answers a message on the connection and window that sent it, and on no other', async () => {
  const { call, emit } = setup();
  writeFileSync(path.join(dir, 'a.txt'), 'hi');
  await call('open', { client: 'w1' }, 1);
  await call('open', { client: 'w1' }, 2);
  const message = { type: 'readFile', path: path.join(dir, 'a.txt') };
  await call('post', { client: 'w1', message }, 2);
  await vi.waitFor(() => expect(sentTo(emit, 2)).toHaveLength(1));
  expect(sentTo(emit, 2)).toMatchObject([
    ['workbench.message', { client: 'w1', message: { type: 'fileContent' } }],
  ]);
  expect(sentTo(emit, 1)).toEqual([]);
});

it('sends a large answer in parts for its window', async () => {
  const { call, emit } = setup();
  writeFileSync(path.join(dir, 'a.txt'), 'x'.repeat(600_000));
  await call('open', { client: 'w1' });
  const message = { type: 'readFile', path: path.join(dir, 'a.txt') };
  await call('post', { client: 'w1', message });
  await vi.waitFor(() => expect(sentTo(emit, 1).at(-1)?.[1]).toMatchObject({ more: false }));
  const parts = sentTo(emit, 1);
  expect(parts.every(([type]) => type === 'workbench.part')).toBe(true);
  const text = parts.map(([, part]) => ('body' in part ? part.body : '')).join('');
  expect(JSON.parse(text)).toMatchObject({ type: 'fileContent', doc: { path: message.path } });
});

it('lets this computer change files in the folders Desktop remembers, as it last named them', async () => {
  const { call, trash } = setup();
  const file = path.join(dir, 'kept', 'a.txt');
  mkdirSync(path.dirname(file));
  const create = {
    client: 'w1',
    call: 'fsMutate',
    args: [{ op: 'createFile', path: file }],
  };
  await call('open', { client: 'w1' });
  expect(await call('call', create)).toMatchObject({ ok: false });
  await call('open', { client: 'w1', folders: [path.dirname(file)] });
  expect(await call('call', create)).toMatchObject({ ok: true });
  expect(existsSync(file)).toBe(true);
  const remove = { client: 'w1', call: 'fsMutate', args: [{ op: 'remove', path: file }] };
  expect(await call('call', remove)).toMatchObject({ ok: true });
  expect(trash).toHaveBeenCalledExactlyOnceWith(file);
  await call('open', { client: 'w1', folders: [] });
  expect(await call('call', remove)).toMatchObject({ ok: false });
});

it('watches plans only in open sessions while remembered documents remain accessible', async () => {
  const watched = vi.spyOn(PlanWatcher.prototype, 'reconcile');
  const { call, module, emit } = setup();
  try {
    await call('open', { client: 'w1' });
    await vi.waitFor(() => expect(watched).toHaveBeenCalled());
    const previous = watched.mock.calls.length;
    await call('open', { client: 'w1', folders: [dir] });
    await vi.waitFor(() => expect(watched.mock.calls.length).toBeGreaterThan(previous));
    expect(watched.mock.lastCall?.[0]).toContain('/w/site');
    expect(watched.mock.lastCall?.[0]).not.toContain(dir);
    const deliver = (message: unknown) =>
      expect(emit).toHaveBeenCalledWith(1, 'workbench.message', {
        client: 'w1',
        message: expect.objectContaining(message),
      });
    await call('post', { client: 'w1', message: { type: 'plan:load', root: dir, slug: 'a' } });
    await vi.waitFor(() => deliver({ type: 'plan:doc', root: dir }));
  } finally {
    await module.close();
    watched.mockRestore();
  }
});

it('runs a call only on what its schema lets through', async () => {
  const { call, trash } = setup();
  await call('open', { client: 'w1', folders: [dir] });
  const args = [{ op: 'remove', path: path.join(dir, 'a'), from: '/x', to: '/y' }];
  await expect(call('call', { client: 'w1', call: 'fsMutate', args })).rejects.toMatchObject({
    kind: 'invalid',
  });
  expect(trash).not.toHaveBeenCalled();
});

it('refuses a message for a window that is not open, and one no part of the engine takes', async () => {
  const { call } = setup();
  const message = { type: 'readFile', path: '/a' };
  await expect(call('post', { client: 'w1', message })).rejects.toMatchObject({
    kind: 'not_found',
  });
  await call('open', { client: 'w1' });
  for (const bad of [{ type: 'ready' }, { type: 'readFile' }, null])
    await expect(call('post', { client: 'w1', message: bad })).rejects.toMatchObject({
      kind: 'invalid',
    });
});

it('sends nothing more to a window that has closed', async () => {
  const { call, emit } = setup();
  await call('open', { client: 'w1' });
  const posted = call('post', { client: 'w1', message: { type: 'readDir', path: dir } });
  await call('close', { client: 'w1' });
  await posted;
  expect(emit).not.toHaveBeenCalled();
});

it('a remote save over a changed file returns conflict, and leaves the file as it is', async () => {
  const { call } = setup();
  const file = path.join(dir, 'a.txt');
  writeFileSync(file, 'theirs');
  await call('open', { client: 'w1', folders: [dir] });
  const save = (expected: string) => {
    const args = [file, 'mine', { expected }];
    return call('call', { client: 'w1', call: 'writeFile', args });
  };
  expect(await save('before')).toMatchObject({ ok: false, conflict: 'changed' });
  expect(readFileSync(file, 'utf8')).toBe('theirs');
  expect(await save('theirs')).toMatchObject({ ok: true });
  expect(readFileSync(file, 'utf8')).toBe('mine');
});

it('logs what was done to files and how it ended, never which file', async () => {
  const { call, log } = setup();
  await call('open', { client: 'w1', folders: [dir] });
  const change = (op: string, file: string) =>
    call('call', { client: 'w1', call: 'fsMutate', args: [{ op, path: file }] });
  await change('createFile', path.join(dir, 'secret.txt'));
  await change('createFile', '/elsewhere/secret.txt');
  expect(log.info.mock.calls).toEqual([
    ['files', 'file operation', { op: 'fsMutate createFile', ok: true }],
    ['files', 'file operation', { op: 'fsMutate createFile', ok: false }],
  ]);
});

it('logs why a part of a download was refused, never which file', async () => {
  const { call, log } = setup();
  await call('open', { client: 'w1', folders: [dir] });
  const args = [{ path: '/elsewhere/secret.txt', offset: 0 }];
  await call('call', { client: 'w1', call: 'readFileChunk', args });
  expect(log.info.mock.calls).toEqual([
    ['files', 'file operation', { op: 'readFileChunk', ok: false, code: 'invalid' }],
  ]);
});

describe('previews', () => {
  const can = async (t: ReturnType<typeof setup>, file: string) => {
    t.emit.mockClear();
    const message = { type: 'html:canPreview', requestId: 'r', path: file };
    await t.call('post', { client: 'w1', message });
    await vi.waitFor(() => expect(t.emit).toHaveBeenCalled());
    const [, , data] = t.emit.mock.calls[0];
    if (!('message' in data) || data.message.type !== 'html:canPreviewResult')
      throw new Error('no preview answer');
    return data.message.result;
  };

  it('gives this computer an address that leads to the file, also after a restart, and none outside its folders', async () => {
    const page = path.join(dir, 'a page.html');
    writeFileSync(page, 'x');
    const t = setup();
    await t.call('open', { client: 'w1', folders: [dir] });
    const result = await can(t, page);
    const address = result.ok ? parsePreviewUrl(result.url) : null;
    expect(address).toMatchObject({ segments: ['a page.html'] });
    const found = { ok: true, path: realpathSync.native(page), contentType: 'text/html' };
    expect(await t.call('preview', address)).toEqual(found);

    const restarted = setup();
    expect(await restarted.call('preview', address)).toMatchObject({ ok: false, status: 404 });
    await restarted.call('open', { client: 'w1', folders: [dir] });
    expect(await restarted.call('preview', address)).toEqual(found);
    // Another connection has none of these folders open.
    expect(await restarted.call('preview', address, 2)).toMatchObject({ ok: false });

    expect(await can(t, '/elsewhere/a.html')).toMatchObject({ ok: false, reason: 'blocked' });
    expect(await can(t, path.join(dir, 'gone.html'))).toMatchObject({ reason: 'missing' });
  });

  it('gives a token for an open folder only, exactly as it is named', async () => {
    const t = setup();
    await t.call('open', { client: 'w1', folders: [dir] });
    const ask = (root: string) =>
      t.call('call', { client: 'w1', call: 'previewOrigin', args: [root] });
    const { token, origin } = (await ask(dir)) as { token: string; origin: string };
    expect(origin).toBe(`conduit-preview://${token}`);
    for (const root of [path.dirname(dir), path.join(dir, 'sub')])
      await expect(ask(root)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('makes a new key when the one it finds is not whole, and keeps a whole one', () => {
    const file = path.join(dir, 'preview.key');
    for (const bytes of [0, 31, 40]) {
      writeFileSync(file, Buffer.alloc(bytes, 1));
      setup();
      const made = readFileSync(file);
      expect(made).toHaveLength(32);
      setup();
      expect(readFileSync(file)).toEqual(made);
    }
    const keys = readdirSync(dir).filter((name) => name.startsWith('preview.key'));
    expect(keys).toEqual(['preview.key']);
  });

  it('keeps its key to itself', () => {
    setup();
    const mode = statSync(path.join(dir, 'preview.key')).mode & 0o777;
    if (process.platform !== 'win32') expect(mode).toBe(0o600);
  });
});

it("serves this machine's settings to its windows and tells each of them of a change", async () => {
  const t = setup();
  for (const client of ['w1', 'w2']) await t.call('open', { client });
  const ask = { client: 'w1', call: 'config', args: [{ op: 'launchers.get' }] };
  expect(await t.call('call', ask)).toMatchObject({ ok: true });
  t.module.configChanged('launchers');
  t.config.flush();
  await vi.waitFor(() => expect(t.emit).toHaveBeenCalledTimes(2));
  const message = { type: 'config:changed', revs: { launchers: expect.any(String) } };
  for (const client of ['w1', 'w2'])
    expect(t.emit).toHaveBeenCalledWith(1, 'workbench.message', { client, message });
});

it('puts back an item that a power cut left on its way, and logs no name', async () => {
  const [records, folder] = [path.join(dir, 'unfinished-moves'), path.join(dir, 'w')];
  for (const made of [records, folder]) mkdirSync(made);
  const [from, staged] = [path.join(folder, 'plan.md'), path.join(folder, '.conduit-moving-1')];
  writeFileSync(staged, 'x');
  writeFileSync(path.join(records, '1.json'), JSON.stringify({ from, staged, copy: false }));
  const { log } = setup();
  await vi.waitFor(() => expect(log.info).toHaveBeenCalled());
  expect(readFileSync(from, 'utf8')).toBe('x');
  expect(log.info.mock.calls).toEqual([['files', 'unfinished moves', { restored: 1, left: 0 }]]);
});

it('removes at its next start what a copy left that was cut off here', async () => {
  const folder = path.join(dir, 'w');
  mkdirSync(folder);
  const [from, to] = [path.join(folder, 'a'), path.join(folder, 'b')];
  writeFileSync(from, 'mine');
  writeFileSync(to, 'old');
  const { call, trash } = setup();
  await call('open', { client: 'w1', folders: [folder] });
  trash.mockReturnValue(new Promise(() => {}));
  const args = [from, to, { onConflict: 'replace' }];
  void call('call', { client: 'w1', call: 'fsCopy', args });
  await vi.waitFor(() => expect(trash).toHaveBeenCalled());
  expect(readdirSync(folder)).toHaveLength(3);
  setup();
  await vi.waitFor(() => expect(readdirSync(folder)).toEqual(['a', 'b']));
  expect(readFileSync(to, 'utf8')).toBe('old');
});

it("answers each window's Library calls from its own connection, checked first", async () => {
  const network = randomUUID();
  const made: (LibraryMachineCalls & LibraryCopyCalls)[] = [];
  const library = vi.fn<NonNullable<WorkbenchDeps['library']>>(() => {
    const calls = fakeLibrary();
    made.push(calls);
    return () => calls;
  });
  const { call } = setup({ library });
  await call('open', { client: 'a' });
  await call('open', { client: 'b' });
  const ask = (client: string, name: string, ...args: unknown[]) =>
    call('call', { client, call: `library.${name}`, args });
  expect(library.mock.calls).toEqual([['local'], ['local']]);
  for (const name of Object.keys(libraryMachineRequests))
    await expect(ask('a', name, { network, path: 7 }), name).rejects.toMatchObject({
      kind: 'invalid',
    });
  for (const fn of Object.values(made[0])) expect(fn).not.toHaveBeenCalled();
  const request = { network, choices: [] };
  expect(await ask('a', 'preview', request)).toBe('preview');
  expect(await ask('b', 'off', { network, harness: 'codex' })).toBe('off');
  expect(made[0].preview).toHaveBeenCalledExactlyOnceWith(request);
  expect(made[0].off).not.toHaveBeenCalled();
  expect(made[1].off).toHaveBeenCalledExactlyOnceWith({ network, harness: 'codex' });
  await expect(ask('a', 'preview')).rejects.toMatchObject({ kind: 'invalid' });
  await expect(ask('a', 'preview', request, request)).rejects.toMatchObject({ kind: 'invalid' });
  for (const name of ['constructor', 'toString', 'nothing'])
    await expect(ask('a', name, request)).rejects.toMatchObject({ kind: 'invalid' });
});
it("answers this computer's window from the saved copy, and checks the request first", async () => {
  const calls = fakeLibrary();
  const { call } = setup({ library: () => () => calls });
  await call('open', { client: 'a' });
  const ask = (name: string, request: object) =>
    call('call', { client: 'a', call: `library.${name}`, args: [request] });
  const network = randomUUID();
  expect(await ask('copy', {})).toBe('copy');
  expect(await ask('copyFile', { network, path: 'notes/a.md' })).toBe('copyFile');
  await expect(ask('copy', { network: 'x' })).rejects.toMatchObject({ kind: 'invalid' });
  await expect(ask('copyFile', { network })).rejects.toMatchObject({ kind: 'invalid' });
});
it('says that a Library needs a network where there is none', async () => {
  const { call } = setup();
  await call('open', { client: 'a' });
  const status = { client: 'a', call: 'library.status', args: [{ network: randomUUID() }] };
  await expect(call('call', status)).rejects.toMatchObject({ kind: 'unavailable' });
});
function fakeLibrary() {
  const names = [...Object.keys(libraryMachineRequests), 'copy', 'copyFile'];
  return Object.fromEntries(
    names.map((name) => [name, vi.fn(async () => name)]),
  ) as unknown as LibraryMachineCalls & LibraryCopyCalls;
}

it('takes a folder for the Library only as the folder browser gives it', async () => {
  const network = randomUUID();
  const calls = fakeLibrary();
  const { call, run } = setup({ library: () => () => calls });
  await call('open', { client: 'a' });
  const ask = (name: string, request: object) =>
    call('call', { client: 'a', call: `library.${name}`, args: [{ network, ...request }] });
  run.mockResolvedValue({ ok: true, value: { path: '/real/docs', parent: '/real', items: [] } });
  await ask('folder', { root: '/link/docs' });
  expect(calls.folder).toHaveBeenCalledExactlyOnceWith({ network, root: '/real/docs' });
  await ask('locate', { prefix: 'docs', root: '/link/docs' });
  expect(calls.locate).toHaveBeenCalledExactlyOnceWith({
    network,
    prefix: 'docs',
    root: '/real/docs',
  });
  run.mockResolvedValue({ ok: false, error: 'blocked' });
  for (const [name, more] of [
    ['folder', {}],
    ['locate', { prefix: 'docs' }],
  ] as const)
    await expect(ask(name, { ...more, root: '/profile' })).rejects.toMatchObject({
      kind: 'not_found',
    });
  await ask('folder', { existing: 'notes' });
  expect(calls.folder).toHaveBeenLastCalledWith({ network, existing: 'notes' });
  expect(calls.locate).toHaveBeenCalledOnce();
});

it("finds the session of an answer in the engine's own list, for as long as the agent waits", () => {
  const { module } = setup({ allowed: true });
  const who = { person: 'p', device: 'd', via: 'client' } as const;
  const post = { type: 'mcp:askAnswer', askId: 'one', answer: 'approve', callerSessionId: 'b' };
  const asked = () =>
    module.remote.workbench.resolve({ kind: 'workbench', body: { post } }, 'workbench', who);
  const pending = { askId: 'one', callerSessionId: 'a', tool: 'close_session', args: {} };
  module.asksChanged([pending as unknown as PendingAsk]);
  expect(asked()).toEqual([{ kind: 'session', machine: 'm', session: 'a' }]);
  module.asksChanged([]);
  expect(asked()).toEqual([]);
});

it('leaves the inspection method unknown outside the test harness', async () => {
  const { call, module } = setup();
  try {
    await expect(call('inspect', { op: 'indexState' })).rejects.toThrow('Unknown workbench method');
  } finally {
    await module.close();
  }
});

it('inspects only the local connection under the test harness', async () => {
  const { call, module } = setup({ e2e: true });
  try {
    expect(await call('inspect', { op: 'indexState' })).toEqual([]);
    await call('open', { client: '1', focused: true });
    await call('post', { client: '1', message: { type: 'visible', ids: [] } });
    await expect(call('inspect', { op: 'hold', at: 'other' })).rejects.toThrow();
  } finally {
    await module.close();
  }
});

it('imports an outside link for the requesting window and asks before replacing a name', async () => {
  const { call, module } = setup();
  const targetDir = path.join(dir, 'workspace');
  const source = path.join(dir, 'outside');
  const link = path.join(dir, 'alias');
  mkdirSync(source);
  mkdirSync(targetDir);
  writeFileSync(path.join(source, 'doc'), 'outside');
  symlinkSync(source, link, 'junction');
  const client = 'a';
  const request = { client, sources: [link], targetDir, opts: { onConflict: 'error' } };
  try {
    await call('open', { client, folders: [targetDir] });
    await call('open', { client: 'b' });
    expect(await call('import', { ...request, client: 'b' })).toMatchObject({ ok: false });
    await expect(call('import', { ...request, client: 'b', roots: [targetDir] })).rejects.toThrow();
    const dest = path.join(targetDir, 'alias');
    expect(await call('import', request)).toEqual({ ok: true, paths: [dest] });
    expect(lstatSync(dest).isSymbolicLink()).toBe(false);
    expect(readFileSync(path.join(dest, 'doc'), 'utf8')).toBe('outside');
    expect(await call('import', request)).toMatchObject({ ok: false, code: 'EEXIST' });
    expect(await call('import', { ...request, targetDir: source })).toMatchObject({ ok: false });
    const out = path.join(targetDir, 'out');
    symlinkSync(source, out, 'junction');
    const other = path.join(dir, 'other');
    writeFileSync(other, 'no');
    expect(await call('import', { client, sources: [other], targetDir: out })).toMatchObject({
      ok: false,
    });
    expect(existsSync(path.join(source, 'other'))).toBe(false);
  } finally {
    await module.close();
  }
});

it('describes local OS open paths and the nearest repository', async () => {
  const { call, module } = setup();
  const work = path.join(dir, 'workspace');
  const repo = path.join(work, 'repo');
  mkdirSync(repo, { recursive: true });
  writeFileSync(path.join(repo, '.git'), 'gitdir: /fixture/elsewhere');
  const source = path.join(repo, 'a.ts');
  writeFileSync(source, 'export {};');
  const missing = path.join(dir, 'missing');
  try {
    expect(
      await call('describePaths', { paths: [source, work, missing], findRepos: true }),
    ).toEqual([
      { path: source, kind: 'file', repo },
      { path: work, kind: 'dir' },
      { path: missing, kind: 'missing' },
    ]);
  } finally {
    await module.close();
  }
});

it('clears a staged import when its window closes before placement', async () => {
  const { call, module, trash } = setup();
  const targetDir = path.join(dir, 'workspace');
  const source = path.join(dir, 'source.txt');
  mkdirSync(targetDir);
  writeFileSync(source, 'new');
  const dest = path.join(targetDir, 'source.txt');
  writeFileSync(dest, 'original');
  let release!: () => void;
  let copied!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const staged = new Promise<void>((resolve) => {
    copied = resolve;
  });
  const real = vi.mocked(cp).getMockImplementation() ?? cp;
  vi.mocked(cp).mockImplementationOnce(async (...args) => {
    await real(...args);
    copied();
    await hold;
  });
  try {
    await call('open', { client: 'a', folders: [targetDir] });
    const importing = call('import', {
      client: 'a',
      sources: [source],
      targetDir,
      opts: { onConflict: 'replace' },
    });
    await Promise.race([
      staged,
      Promise.resolve(importing).then(() => {
        throw Error('Import finished before staging');
      }),
    ]);
    await call('close', { client: 'a' });
    release();
    expect(await importing).toMatchObject({ ok: false });
    expect(trash).not.toHaveBeenCalled();
    expect(readFileSync(dest, 'utf8')).toBe('original');
    expect(readdirSync(targetDir)).toEqual(['source.txt']);
  } finally {
    release();
    await module.close();
  }
});

it('brings back what an earlier version left once its project is open, and says where the rest is', async () => {
  const top = realpathSync(dir);
  const staged = `.conduit-moving-${'0'.repeat(8)}`;
  mkdirSync(path.join(top, 'unfinished-moves'));
  for (const name of ['one', 'two']) {
    mkdirSync(path.join(top, name));
    writeFileSync(path.join(top, name, staged), name);
    symlinkSync(path.join(top, name), path.join(top, `${name}-opened`), 'junction');
    const at = (file: string) => path.join(top, `${name}-opened`, file);
    writeFileSync(
      path.join(top, 'unfinished-moves', `${name}.json`),
      JSON.stringify({ from: at('item'), staged: at(staged), copy: false }),
    );
  }
  const { call, emit } = setup();
  await call('open', { client: 'w1', folders: [path.join(top, 'one-opened')] });
  const told = () => emit.mock.calls.filter(([, , data]) => JSON.stringify(data).includes(staged));
  await vi.waitFor(() => expect(told()).toHaveLength(1));
  const message = expect.stringContaining(`It is at ${path.join(top, 'two', staged)} now`);
  const shown = { client: 'w1', message: { type: 'error', message } };
  expect(told()[0]).toEqual([1, 'workbench.message', shown]);
  expect(readFileSync(path.join(top, 'one', 'item'), 'utf8')).toBe('one');
  expect(existsSync(path.join(top, 'two', 'item'))).toBe(false);
});
