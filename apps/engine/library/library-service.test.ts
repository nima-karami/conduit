import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LibraryConfig, LibraryServer } from '../../../packages/workspace/contracts/library';
import { INDEX_FALLBACK } from '../../../packages/workspace/contracts/library';
import { createLibraryServer, type LibraryActivityRow } from './service';
import * as sourceIndex from './source-index';

const local = { machine: 'local', sessionId: 's1', handle: 'leader' };
const remote = { machine: 'remote', sessionId: 's1', handle: 'leader' };
let folder: string;
let root: string;
let userData: string;
let server: LibraryServer;
let config: LibraryConfig;
let rows: LibraryActivityRow[];
let callbacks: (() => void)[];
let timestamp: number;
let remoteRole: string | null;

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'library-service-'));
  root = path.join(folder, 'home');
  userData = path.join(folder, 'state');
  fs.mkdirSync(path.join(root, '.claude', 'skills', 'x'), { recursive: true });
  fs.mkdirSync(path.join(root, '.ssh'));
  fs.writeFileSync(
    path.join(root, '.claude/skills/x/SKILL.md'),
    '---\nname: Example\ndescription: Test skill\n---',
  );
  fs.writeFileSync(path.join(root, '.claude/.credentials.json'), 'private');
  fs.writeFileSync(path.join(root, 'note.md'), 'first\nsecond\nthird');
  fs.writeFileSync(path.join(root, 'binary.dat'), Buffer.from([1, 0, 2]));
  fs.writeFileSync(path.join(root, '.env.local'), 'private');
  fs.writeFileSync(path.join(root, 'id_ed25519'), 'private');
  fs.writeFileSync(path.join(root, '.gitignore'), 'ignored.txt\n');
  fs.writeFileSync(path.join(root, 'ignored.txt'), 'private');
  const outside = path.join(folder, 'outside');
  fs.writeFileSync(outside, 'private');
  fs.symlinkSync(outside, path.join(root, 'escape.md'));
  const collection = {
    id: 'c-12345678',
    name: 'Notes',
    sources: [{ id: 's-12345678', name: 'Docs', kind: 'folder' as const, path: root, exclude: [] }],
  };
  config = {
    rev: 0,
    collections: [collection],
    roleCollections: { worker: [collection.id] },
  };
  rows = [];
  callbacks = [];
  timestamp = 0;
  remoteRole = null;
  server = startServer();
});

function startServer() {
  return createLibraryServer({
    userData,
    now: () => timestamp,
    home: root,
    roleOf: (caller) => (caller.machine === 'local' ? 'worker' : remoteRole),
    record: (row) => rows.push(row),
    watchDir: (_dir, _opts, onChange) => {
      callbacks.push(() => onChange('change', null));
      return { close: vi.fn() };
    },
  });
}

afterEach(() => {
  server.stop();
  vi.useRealTimers();
  fs.rmSync(folder, { recursive: true, force: true });
});

const assertNoLocation = (value: unknown) => {
  expect(JSON.stringify(value)).not.toContain(folder);
  return value;
};
const settled = async () => {
  await vi.waitFor(() => expect(server.ui().sources['s-12345678']?.state).toBe('ok'));
};

test('confines reads, masks all refusal reasons and exposes only logical targets in activity', async () => {
  expect(server.save(config)).toEqual({ ok: true, rev: 1 });
  const empty = await server.browse(remote, {});
  expect(empty).toEqual({
    ok: true,
    value: { entries: [], message: 'No collections are shared with this session.' },
  });
  const denied = await server.read(remote, { path: 'Notes/Docs/note.md' });
  remoteRole = 'worker';
  for (const p of [
    'absent',
    '../note.md',
    'x:stream',
    '%2fetc',
    'foo\\bar',
    '.env.local',
    'id_ed25519',
    'ignored.txt',
    '.claude/.credentials.json',
    'escape.md',
  ]) {
    const result = await server.read(remote, { path: `Notes/Docs/${p}` });
    expect(JSON.stringify(result)).toBe(JSON.stringify(denied));
    assertNoLocation(result);
  }
  expect(await server.read(remote, { path: '//host/share/file' })).toEqual(denied);
  expect(await server.read(remote, { path: `${folder}/home/note.md` })).toEqual(denied);
  expect(await server.read(local, { path: 'Notes/Docs/binary.dat' })).toMatchObject({
    error: { code: 'binary' },
  });
  expect(
    assertNoLocation(await server.read(local, { path: 'Notes/Docs/note.md', limit: 1, offset: 1 })),
  ).toEqual({
    ok: true,
    value: { path: 'Notes/Docs/note.md', text: 'second', totalLines: 3, nextOffset: 2 },
  });
  expect(await server.read(local, { path: 'Notes/Docs/.claude/skills/x/SKILL.md' })).toMatchObject({
    ok: true,
  });
  expect(rows.some(({ reason }) => reason === 'symlink_out')).toBe(true);
  expect(rows.some(({ reason }) => reason === 'traversal')).toBe(true);
  expect(rows.some(({ target }) => target === null)).toBe(true);
  assertNoLocation(rows);
  await settled();
  const search = await server.search(remote, { query: 'Test skill', kind: 'skill' });
  expect(search).toMatchObject({
    ok: true,
    value: { hits: [{ path: 'Notes/Docs/.claude/skills/x/SKILL.md' }] },
  });
  if (!search.ok) throw new Error('Expected one skill hit');
  expect(await server.read(remote, { path: search.value.hits[0].path })).toMatchObject({
    ok: true,
  });
});

test('a source added through a linked folder is saved as its real path and read', async () => {
  const linked = path.join(folder, 'linked-home');
  fs.symlinkSync(root, linked);
  config.collections[0].sources[0].path = linked;
  expect(server.save(config).ok).toBe(true);
  await settled();
  expect(server.ui().config.collections[0].sources[0].path).toBe(fs.realpathSync.native(root));
  expect(await server.read(local, { path: 'Notes/Docs/note.md' })).toMatchObject({ ok: true });
});

test.each(['the source', 'its parent'])(
  'a link that replaces %s after it was saved is refused, also after a restart',
  async (replaced) => {
    const parent = path.join(folder, 'repo');
    const source = path.join(parent, 'docs');
    const unshared = path.join(folder, 'unshared');
    for (const dir of [source, path.join(unshared, 'docs')]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(source, 'note.md'), 'shared');
    fs.writeFileSync(path.join(unshared, 'docs', 'note.md'), 'private');
    config.collections[0].sources[0].path = source;
    expect(server.save(config).ok).toBe(true);
    await settled();
    expect(await server.read(local, { path: 'Notes/Docs/note.md' })).toMatchObject({ ok: true });

    const swapped = replaced === 'the source' ? source : parent;
    fs.renameSync(swapped, path.join(folder, 'moved'));
    fs.symlinkSync(replaced === 'the source' ? path.join(unshared, 'docs') : unshared, swapped);
    const refused = { ok: false, error: { code: 'not_found' } };
    expect(await server.read(local, { path: 'Notes/Docs/note.md' })).toMatchObject(refused);

    server.stop();
    server = startServer();
    await vi.waitFor(() => expect(server.ui().sources['s-12345678']?.state).toBe('missing'));
    expect(await server.read(local, { path: 'Notes/Docs/note.md' })).toMatchObject(refused);
  },
);

test('names only the exact home folder in source warnings', async () => {
  expect(assertNoLocation(await server.checkSource(root))).toMatchObject({
    verdict: 'warning',
    message: expect.stringContaining('under your home folder'),
  });
  expect(assertNoLocation(await server.checkSource(folder))).toMatchObject({
    verdict: 'warning',
    message: expect.stringContaining('under this folder'),
  });
});

test('uses generic source warning copy at the drive root', async () => {
  const driveRoot = fs.realpathSync.native(path.parse(folder).root);
  const readdir = vi.spyOn(fs.promises, 'readdir').mockResolvedValue([]);
  try {
    expect(assertNoLocation(await server.checkSource(driveRoot))).toMatchObject({
      verdict: 'warning',
      message: expect.stringContaining('under this folder'),
    });
    expect(readdir).toHaveBeenCalledWith(driveRoot, { withFileTypes: true });
  } finally {
    readdir.mockRestore();
  }
});

test('saves atomically, checks sources and enforces revision', async () => {
  expect(assertNoLocation(await server.checkSource(path.join(root, '.ssh')))).toMatchObject({
    verdict: 'refused',
  });
  expect(assertNoLocation(await server.checkSource(root))).toMatchObject({
    verdict: 'warning',
    files: 4,
  });
  expect(server.save(config)).toEqual({ ok: true, rev: 1 });
  expect(server.save(config)).toMatchObject({ ok: false, reason: 'stale_rev' });
  const nested = structuredClone(config);
  nested.rev = 1;
  nested.collections[0].sources.push({
    id: 's-23456789',
    name: 'Note',
    kind: 'file',
    path: path.join(root, 'note.md'),
    exclude: [],
  });
  expect(server.save(nested)).toEqual({
    ok: false,
    reason: 'invalid',
    message: 'Already included through Docs.',
  });
  await settled();
  expect(assertNoLocation(server.indexText(local))).toContain(
    'Notes. Skills:\nExample — Test skill',
  );
  expect(server.indexText(remote)).toBe(INDEX_FALLBACK);
  expect(JSON.parse(fs.readFileSync(path.join(userData, 'library/library.json'), 'utf8')).rev).toBe(
    1,
  );
});

test('refreshes after watch events and serves changed content immediately', async () => {
  expect(server.save(config)).toMatchObject({ ok: true });
  await settled();
  expect(assertNoLocation(await server.browse(local, { path: 'Notes/Docs' }))).toMatchObject({
    ok: true,
    value: {
      entries: expect.arrayContaining([expect.objectContaining({ path: 'Notes/Docs/binary.dat' })]),
    },
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fs.writeFileSync(path.join(root, 'new.md'), 'fresh phrase');
  callbacks[0]();
  callbacks[0]();
  expect(await server.read(local, { path: 'Notes/Docs/new.md' })).toMatchObject({ ok: true });
  await vi.advanceTimersByTimeAsync(4900);
  vi.useRealTimers();
  await vi.waitFor(() => expect(server.ui().sources['s-12345678']?.files).toBe(5));
  expect(assertNoLocation(await server.search(local, { query: 'fresh phrase' }))).toMatchObject({
    ok: true,
    value: { hits: [expect.objectContaining({ path: 'Notes/Docs/new.md' })] },
  });
  expect(assertNoLocation(await server.preview('c-12345678', 's-12345678', ''))).toMatchObject({
    ok: true,
    value: expect.arrayContaining([
      expect.objectContaining({ rel: '.env.local', excluded: 'never_served' }),
    ]),
  });
});

test('rate limits by machine and session', async () => {
  for (let n = 0; n < 60; n++) expect((await server.browse(remote, {})).ok).toBe(true);
  expect(await server.browse(remote, {})).toMatchObject({ error: { code: 'rate_limited' } });
  expect((await server.browse({ ...remote, sessionId: 'other' }, {})).ok).toBe(true);
  expect((await server.browse(local, {})).ok).toBe(true);
  timestamp += 60000;
  expect((await server.browse(remote, {})).ok).toBe(true);
});

test('deletion removes the collection from its role immediately', async () => {
  expect(server.save(config).ok).toBe(true);
  await settled();
  expect(server.save({ ...config, rev: 1, collections: [] })).toEqual({ ok: true, rev: 2 });
  expect(server.ui().config.roleCollections).toEqual({ worker: [] });
  expect(server.indexText(local)).toBe(INDEX_FALLBACK);
  expect(await server.read(local, { path: 'Notes/Docs/note.md' })).toMatchObject({
    error: { code: 'not_found' },
  });
});

test('pages long files by line and distinguishes oversized pages from binary data', async () => {
  expect(server.save(config).ok).toBe(true);
  await settled();
  const line = 'long line '.repeat(1000);
  fs.writeFileSync(path.join(root, 'big.txt'), Array(30).fill(line).join('\r\n'));
  expect(await server.read(local, { path: 'Notes/Docs/big.txt' })).toMatchObject({
    error: { code: 'too_large' },
  });
  expect(await server.read(local, { path: 'Notes/Docs/big.txt', limit: 1, offset: 28 })).toEqual({
    ok: true,
    value: { path: 'Notes/Docs/big.txt', text: line, totalLines: 30, nextOffset: 29 },
  });
  expect(await server.read(local, { path: 'Notes/Docs/big.txt', limit: 30 })).toMatchObject({
    error: { code: 'too_large' },
  });
});

test('sharing a parent cannot expose the server-private Library config', async () => {
  const parent = structuredClone(config);
  parent.collections[0].sources[0].path = folder;
  fs.mkdirSync(userData);
  fs.writeFileSync(path.join(userData, 'server-secret'), 'private secret');
  fs.writeFileSync(path.join(userData, 'identity.json'), 'private secret key');
  expect(server.save(parent).ok).toBe(true);
  await settled();
  const alias = path.join(folder, 'settings-alias');
  fs.symlinkSync(userData, alias);
  const privateRefusal = {
    verdict: 'refused',
    message: 'Conduit never shares its private data folder.',
  };
  expect(await server.checkSource(userData)).toEqual(privateRefusal);
  expect(await server.checkSource(alias)).toEqual(privateRefusal);
  expect(await server.checkSource(path.join(userData, 'server-secret'))).toMatchObject({
    verdict: 'refused',
  });
  const privateSource = structuredClone(config);
  privateSource.rev = 1;
  privateSource.collections[0].sources[0].path = userData;
  expect(server.save(privateSource)).toMatchObject({ ok: false, reason: 'invalid' });
  const missing = await server.read(local, { path: 'Notes/Docs/absent' });
  for (const name of ['library/library.json', 'server-secret', 'identity.json']) {
    const result = await server.read(local, { path: `Notes/Docs/state/${name}` });
    expect(result).toEqual(missing);
    assertNoLocation(result);
  }
  const hidden = await server.search(local, { query: 'secret' });
  expect(hidden).toEqual({ ok: true, value: { hits: [], partial: false } });
});

test('stop ends a walk already waiting on its first directory', async () => {
  const original = fs.promises.readdir;
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const directories: string[] = [];
  const watched = fs.realpathSync.native(root);
  const readdir = vi.spyOn(fs.promises, 'readdir').mockImplementation(async (...args) => {
    const dir = String(args[0]);
    directories.push(dir);
    if (dir === watched) {
      started.resolve();
      await resume.promise;
    }
    return Reflect.apply(original, fs.promises, args);
  });
  try {
    expect(server.save(config).ok).toBe(true);
    await started.promise;
    server.stop();
    resume.resolve();
    await original(watched);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(directories).toEqual([watched]);
  } finally {
    resume.resolve();
    readdir.mockRestore();
  }
});

test.each([
  '.aws',
  '.azure',
  '.config/gcloud',
  'Library/Keychains',
  '.docker/config.json',
  '.kube',
  '.config/gh/hosts.yml',
  '.gnupg',
  '.password-store',
  '.mozilla',
  '.config/google-chrome',
  '.config/chromium',
  '.config/BraveSoftware',
  'Library/Application Support/Google',
  'Library/Application Support/Firefox',
  'Library/Application Support/BraveSoftware',
  'AppData/Roaming/Mozilla',
  'AppData/Local/Google/Chrome',
])('refuses credential source %s', async (rel) => {
  const abs = path.join(root, rel);
  if (/\.(json|yml)$/.test(rel)) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, 'private');
  } else {
    fs.mkdirSync(abs, { recursive: true });
  }
  expect(await server.checkSource(abs)).toEqual({
    verdict: 'refused',
    message: 'Conduit never shares credential folders.',
  });
});

test('browse and read hide a credential directory and everything below it', async () => {
  fs.mkdirSync(path.join(root, '.config', 'GH'), { recursive: true });
  fs.writeFileSync(path.join(root, '.config', 'GH', 'config.yml'), 'private');
  fs.writeFileSync(path.join(root, '.config', 'public.md'), 'shared');
  expect(server.save(config).ok).toBe(true);
  await settled();
  const list = await server.browse(local, { path: 'Notes/Docs/.config' });
  expect(list).toMatchObject({
    ok: true,
    value: { entries: [{ path: 'Notes/Docs/.config/public.md' }] },
  });
  const missing = await server.read(local, { path: 'Notes/Docs/absent' });
  expect(await server.browse(local, { path: 'Notes/Docs/.config/GH' })).toEqual(missing);
  expect(await server.read(local, { path: 'Notes/Docs/.config/GH/config.yml' })).toEqual(missing);
});

test('role access names only known collections and loses a deleted one', async () => {
  expect(server.save({ ...config, roleCollections: { worker: ['c-ffffffff'] } })).toMatchObject({
    ok: false,
    reason: 'invalid',
  });
  expect(
    server.save({ ...config, roleCollections: { worker: [config.collections[0].id] } }).ok,
  ).toBe(true);
  expect(server.ui().config.roleCollections).toEqual({ worker: [config.collections[0].id] });
  expect(
    server.save({
      ...config,
      rev: 1,
      collections: [],
      roleCollections: { worker: [config.collections[0].id] },
    }).ok,
  ).toBe(true);
  expect(server.ui().config.roleCollections).toEqual({ worker: [] });
});

test('removing a source aborts its in-flight index work', () => {
  const index = vi.spyOn(sourceIndex, 'createSourceIndex');
  try {
    expect(server.save(config).ok).toBe(true);
    const signal = index.mock.calls[0]?.[2];
    expect(signal?.aborted).toBe(false);
    expect(server.save({ ...server.ui().config, collections: [], roleCollections: {} }).ok).toBe(
      true,
    );
    expect(signal?.aborted).toBe(true);
  } finally {
    index.mockRestore();
  }
});
