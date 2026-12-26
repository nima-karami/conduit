import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type ReadTreeResult, TREE_PART_BYTES } from '@conduit/workspace/contracts/read-tree';
import { listDir } from '@conduit/workspace/file-service';
import { folderEntries } from '@conduit/workspace/tree-text';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { localReach, remoteReach } from '../reach';
import { createIgnoredNames } from './ignored-names';
import { createTreeWalks, repoOf, type TreeWalkDeps } from './tree-walk';

let root: string;
beforeEach(() => {
  root = testTempDir('conduit-tree-walk-');
});
afterEach(() => vi.useRealTimers());

const put = (file: string, text = 'x') => {
  const full = path.join(root, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text);
};
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', args, { cwd: path.join(root, dir), stdio: 'pipe' });
const local = localReach(() => [root]);

function open(over: Partial<TreeWalkDeps> = {}) {
  const deps = { list: listDir, ignored: createIgnoredNames().below, repoOf, ...over };
  return createTreeWalks(deps);
}
const MB = 1024 * 1024;
type Ask = Omit<
  Extract<Parameters<ReturnType<typeof open>['read']>[0], { maxBytes: number }>,
  'path'
>;
const good = (part: ReadTreeResult) => {
  if (!part.ok) throw Error(part.error);
  return part;
};
/** Every part of one walk, as a client asks for them. */
async function all(walks = open(), ask: Ask = { maxBytes: MB }, reach = local) {
  const parts = [good(await walks.read({ path: root, ...ask }, reach))];
  for (let last = parts[0]; last.walk; last = parts[parts.length - 1])
    parts.push(good(await walks.read({ path: root, walk: last.walk }, reach)));
  const folders = parts.flatMap((part) => part.folders);
  const names = (rel: string) => {
    const text = folders.find(([at]) => at === rel)?.[1];
    return text === undefined ? undefined : folderEntries(text);
  };
  return {
    parts,
    folders,
    order: folders.map(([rel]) => rel),
    names,
    left: parts.flatMap((p) => p.left),
  };
}

it('lists every folder once, the top first', async () => {
  for (const file of ['a/b/c/deep.ts', 'a/one.ts', 'z/two.ts', 'top.ts']) put(file);
  const { order, names, parts } = await all();
  expect(order).toEqual(['', 'a', 'z', 'a/b', 'a/b/c']);
  expect(names('')).toEqual([
    { name: 'a', kind: 'dir' },
    { name: 'z', kind: 'dir' },
    { name: 'top.ts', kind: 'file' },
  ]);
  expect(parts).toHaveLength(1);
});

it('shows an ignored folder and never looks inside, with one ignore check a level', async () => {
  git('', 'init');
  put('.gitignore', 'node_modules\n*.log\n/a/skip\n');
  for (const file of [
    'node_modules/x/y.js',
    'a/skip/z',
    'a/src/app.log',
    'b/node_modules/q',
    'b/c/d',
  ])
    put(file);
  const ignored = vi.fn(createIgnoredNames().below);
  const { order, names } = await all(open({ ignored }));
  expect(order).toEqual(['', 'a', 'b', 'a/src', 'b/c']);
  expect(names('')?.[2]).toEqual({ name: 'node_modules', kind: 'dir', ignored: true });
  expect(names('a/src')).toEqual([{ name: 'app.log', kind: 'file', ignored: true }]);
  expect(ignored).toHaveBeenCalledTimes(3);
});

it('asks each repository about its own files', async () => {
  git('', 'init');
  put('lib/.gitignore', 'out\n');
  git('lib', 'init');
  put('lib/out/big.bin');
  put('lib/src/a.ts');
  put('.gitignore', 'src\n');
  git('', 'add', '.gitignore');
  // A real submodule: Git refuses to answer for a path inside it.
  git('lib', '-c', 'user.name=a', '-c', 'user.email=a@b.c', 'commit', '-qm', 'x', '--allow-empty');
  git('', '-c', 'advice.addEmbeddedRepo=false', 'add', 'lib');
  const { order } = await all();
  expect(order).toEqual(['', 'lib', 'lib/src']);
  const only = await all(open(), { maxBytes: MB, first: ['lib', 'lib/src'], only: true });
  expect(only.names('lib')).toContainEqual({ name: 'out', kind: 'dir', ignored: true });
});

it('stops when git gives no answer, rather than walk into what may be ignored', async () => {
  put('a/b/c.ts');
  const { order } = await all(
    open({ ignored: async (_, paths) => (paths[0].includes('/') ? null : new Set()) }),
  );
  expect(order).toEqual(['']);
});

it('takes the folders it is asked to first, and what leads to them', async () => {
  for (const file of ['a/b/c/x', 'm/n/o/p/y', 'z/q/w']) put(file);
  const { order } = await all(open(), { maxBytes: MB, first: ['z', 'm/n/o', 'gone/x'] });
  expect(order.slice(0, 5)).toEqual(['', 'm', 'z', 'm/n', 'm/n/o']);
  expect(order.slice(5)).toEqual(['a', 'z/q', 'a/b', 'a/b/c', 'm/n/o/p']);
});

it('lists only the named folders when asked to', async () => {
  for (const file of ['a/b/c/x', 'z/q/w']) put(file);
  const { order, left } = await all(open(), { maxBytes: MB, first: ['a/b', 'gone'], only: true });
  expect(order).toEqual(['a/b']);
  expect(left).toEqual(['gone']);
});

it('leaves out a very wide folder and one it cannot read, and goes on', async () => {
  for (let i = 0; i <= 1000; i++) put(`wide/${i}`);
  put('ok/a');
  put('shut/a');
  chmodSync(path.join(root, 'shut'), 0);
  try {
    const { order, left } = await all();
    // Root reads everything, as on some CI machines.
    expect(order).toEqual(process.getuid?.() === 0 ? ['', 'ok', 'shut'] : ['', 'ok']);
    expect(left).toContain('wide');
  } finally {
    chmodSync(path.join(root, 'shut'), 0o755);
  }
});

it('shows a linked folder and never follows it', async () => {
  put('a/b.ts');
  symlinkSync(root, path.join(root, 'a', 'loop'), 'junction');
  const { order, names } = await all();
  expect(order).toEqual(['', 'a']);
  expect(names('a')?.map((e) => e.name)).toContain('loop');
});

it('answers in parts and cuts a project at its deepest folders', async () => {
  for (let i = 0; i < 40; i++)
    for (let j = 0; j < 30; j++) put(`dir-${i}/inner/a-file-with-a-long-name-number-${j}.ts`);
  const whole = await all();
  expect(whole.parts.length).toBeGreaterThan(1);
  for (const { folders } of whole.parts)
    expect(Buffer.byteLength(JSON.stringify(folders))).toBeLessThanOrEqual(TREE_PART_BYTES);
  expect(new Set(whole.order).size).toBe(81);
  const cut = await all(open(), { maxBytes: 30_000 });
  expect(cut.order.filter((rel) => rel && !rel.includes('/'))).toHaveLength(40);
  expect(cut.order.length).toBeLessThan(81);
});

it('gives up a walk that takes too long and keeps what it had', async () => {
  put('a/b/c');
  const list: TreeWalkDeps['list'] = (dir) =>
    dir === path.join(root, 'a') ? new Promise(() => {}) : listDir(dir);
  const { order } = await all(open({ list, stuckMs: 50 }));
  expect(order).toEqual(['']);
});

it('goes on in the next part when a slow git uses up the time of one', async () => {
  put('a/b/c/file');
  const { below } = createIgnoredNames();
  const ignored: TreeWalkDeps['ignored'] = async (...ask) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return below(...ask);
  };
  const { order, parts } = await all(open({ ignored, partMs: 10 }));
  expect(order).toEqual(['', 'a', 'a/b', 'a/b/c']);
  expect(parts.length).toBeGreaterThan(1);
});

it('asks about access again for each part, and shows nothing a filtered reader may not see', async () => {
  for (let i = 0; i < 400; i++) put(`d${i}/${'n'.repeat(80)}/below/file`);
  put('secret/key');
  let roots = [root];
  const reach = remoteReach({
    roots: () => roots,
    files: 'filtered',
    isSecret: (at) => at.split(path.sep).includes('secret'),
  });
  const walks = open();
  const whole = await all(walks, { maxBytes: MB }, reach);
  expect(JSON.stringify(whole.folders)).not.toContain('secret');
  const began = good(await walks.read({ path: root, maxBytes: MB }, reach));
  roots = [];
  const after = good(await walks.read({ path: root, walk: began.walk ?? '' }, reach));
  expect(began.folders.length + after.folders.length).toBeLessThan(whole.folders.length);
});

it('forgets a walk that nobody goes on with, one for another folder, and all when it closes', async () => {
  for (let i = 0; i < 500; i++) put(`d${i}/${'n'.repeat(80)}`);
  const walks = open();
  const begin = async () => good(await walks.read({ path: root, maxBytes: MB }, local)).walk ?? '';
  const next = async (at: string, walk: string) => (await walks.read({ path: at, walk }, local)).ok;
  expect(await next(path.join(root, 'd1'), await begin())).toBe(false);
  const used = await begin();
  expect(await next(root, used)).toBe(true);
  expect(await next(root, used)).toBe(false);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const idle = await begin();
  vi.advanceTimersByTime(30_001);
  expect(await next(root, idle)).toBe(false);
  const open_ = await begin();
  walks.close();
  expect(await next(root, open_)).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
