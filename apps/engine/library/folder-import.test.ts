import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { watchDir } from '@conduit/node-support/watch-dir';
import { afterEach, expect, it } from 'vitest';
import { createFolderImport, createLocalReads } from './folder-import';
import { createLibraryModule } from './reader';
import { createLibraryServer } from './service';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});
async function setup(self: () => { person: string; device: string } | null = () => null) {
  const base = mkdtempSync(join(tmpdir(), 'local-')),
    home = join(base, 'home'),
    userData = join(base, 'private');
  mkdirSync(home);
  writeFileSync(join(home, 'notes.md'), 'local text');
  writeFileSync(join(home, '.env'), 'excluded');
  writeFileSync(join(home, 'private.txt'), 'hidden');
  const local = createLibraryServer({
    userData,
    home,
    now: Date.now,
    watchDir,
    roleOf: (c) => c.sessionId,
    record() {},
  });
  const id = 'c-12345678';
  const result = local.save({
    rev: 0,
    collections: [
      {
        id,
        name: 'Guides',
        sources: [
          { id: 's-12345678', name: 'Docs', path: home, kind: 'folder', exclude: ['private.txt'] },
        ],
      },
    ],
    roleCollections: { worker: [id] },
  });
  expect(result.ok).toBe(true);
  await expect.poll(() => local.ui().sources['s-12345678']?.state).toBe('ok');
  let requests = 0;
  const mod = createLibraryModule({
    local,
    directory: join(base, 'mirror'),
    key: randomBytes(32),
    network: { self, networks: () => [], onEvent: () => () => {} },
    sessions: {
      role: (s) => s,
      roots: () => [home],
      space: () => null,
      running: () => [],
      all: () => [],
    },
    cloud: {
      async library() {
        requests++;
        throw Error('Offline');
      },
    },
  });
  cleanup.push(async () => {
    await mod.close();
    local.stop();
    rmSync(base, { recursive: true, force: true });
  });
  await mod.start();
  return { mod, local, requests: () => requests };
}
it.each(['close', 'sign out', 'switch person'])(
  'refuses a local read still in flight at %s',
  async (change) => {
    let identity: { person: string; device: string } | null = { person: 'ana', device: 'phone' };
    const { mod } = await setup(() => identity);
    const read = () => mod.tools.call('read_library', { path: 'Guides/Docs/notes.md' }, 'worker');
    expect(await read()).toMatchObject({ ok: true, value: { text: 'local text' } });
    const pending = read();
    if (change === 'close') await mod.close();
    else identity = change === 'sign out' ? null : { person: 'ben', device: 'phone' };
    expect(await pending).toMatchObject({ ok: false, error: 'no_access' });
  },
);
it('signed out, existing folders are still readable only by permitted local agents', async () => {
  const { mod, requests } = await setup();
  const args = { path: 'Guides/Docs/notes.md' };
  expect(await mod.tools.call('read_library', args, 'worker')).toMatchObject({
    ok: true,
    value: { text: 'local text' },
  });
  expect((await mod.tools.call('read_library', args, 'other')).ok).toBe(false);
  expect(mod.imports?.list()).toMatchObject([{ name: 'Guides', sources: [{ name: 'Docs' }] }]);
  expect(requests()).toBe(0);
});
it('previews existing folders offline and carries over collection names, exclusions and agent roles', async () => {
  const { mod, requests } = await setup();
  const preview = await mod.imports?.preview('c-12345678');
  expect(preview?.collection).toMatchObject({
    name: 'Guides',
    paths: ['Guides/Docs'],
    agentRoles: ['worker'],
    people: [],
    spaces: [],
  });
  expect(preview?.files).toEqual(['Guides/Docs/notes.md']);
  expect(preview?.excluded.map((e) => e.path).sort()).toEqual([
    'Guides/Docs/.env',
    'Guides/Docs/private.txt',
  ]);
  expect(requests()).toBe(0);
});
it('takes a reviewed folder plan once and keeps excluded files out of it', async () => {
  const { local } = await setup();
  const imports = createFolderImport(local, { status: () => [] });
  const preview = await imports.preview('c-12345678');
  const [source] = imports.take(preview.token);
  expect(source.prefix).toBe('Guides/Docs');
  expect(source.exclude).toEqual(['private.txt']);
  expect([...source.preview.files.keys()]).toEqual(['notes.md']);
  expect(() => imports.take(preview.token)).toThrow(/Preview/);
});

it('an imported source cannot bypass review or reveal its old heading to another role', async () => {
  const { local } = await setup();
  const reader = createLocalReads(local, {
    status: () => [{ prefix: 'Guides/Docs', state: 'connected', pending: undefined }],
  });
  const args = { path: 'Guides/Docs/notes.md' };
  expect(await reader.read('worker', 'read_library', args)).toMatchObject({
    ok: true,
    value: { text: 'local text' },
  });
  expect(await reader.read('worker', 'read_library', args, 'network')).toBeUndefined();
  expect(await reader.read('worker', 'browse_library', {}, 'network')).toMatchObject({
    ok: true,
    value: { entries: [] },
  });
});
it('uses the same collection identity, includes the importer, refuses changed config and names skipped files', async () => {
  const { local } = await setup();
  let person = crypto.randomUUID();
  const device = crypto.randomUUID();
  const imports = createFolderImport(local, { status: () => [] }, () => ({ device, person }));
  if (!imports) throw Error();
  const first = await imports.preview('c-12345678');
  const config = local.ui().config;
  const single = join(config.collections[0].sources[0].path, '..', 'single.md');
  writeFileSync(single, 'test');
  expect(
    local.save({
      ...config,
      collections: config.collections.map((c) => ({
        ...c,
        sources: [
          ...c.sources,
          { id: 's-22222222', kind: 'file', name: 'Single', path: single, exclude: [] },
        ],
      })),
    }).ok,
  ).toBe(true);
  expect(() => imports.take(first.token)).toThrow(/Preview/);
  const second = await imports.preview('c-12345678');
  person = crypto.randomUUID();
  expect(() => imports.take(second.token)).toThrow(/Preview/);
  expect(second.collection.id).toBe(first.collection.id);
  expect(second.excluded.map((e) => e.path)).toContain('Guides/Single');
  expect(second.collection.people).toMatchObject([
    { id: first.collection.people[0].id, level: 'read-propose' },
  ]);
});
