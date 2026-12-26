import { afterEach, expect, it, vi } from 'vitest';
import type { FolderIo } from './list-folders';
import { searchFolders } from './search-folders';

const failure = (code: string) => Object.assign(new Error(code), { code });
const entry = (name: string, link = false) => ({
  name,
  isDirectory: () => !link,
  isSymbolicLink: () => link,
});
/** Folders by path; a name ending in `@` is a link. */
function tree(paths: Record<string, string[]>, over: Partial<FolderIo> = {}): FolderIo {
  return {
    profile: '/private/engine',
    home: '/work',
    platform: 'linux',
    realpath: async (path) => path,
    stat: async () => ({ isDirectory: () => true }),
    readdir: async (path) =>
      (paths[path] ?? []).map((n) => entry(n.replace(/@$/, ''), n.endsWith('@'))),
    open: async () => {},
    mkdir: async () => {},
    ...over,
  };
}
const q = { under: '/work', text: 'site', hidden: false, files: 'owner' } as const;
const paths = (r: Awaited<ReturnType<typeof searchFolders>>) =>
  r.reply.ok ? r.reply.value.matches.map((m) => m.path) : r.reply.error;

afterEach(() => vi.useRealTimers());

it('finds names at any level, nearest first, without regard to case', async () => {
  const io = tree({
    '/work': ['a', 'My Site'],
    '/work/a': ['b', 'site-two'],
    '/work/a/b': ['SITE'],
  });
  expect(paths(await searchFolders(q, io))).toEqual([
    '/work/My Site',
    '/work/a/site-two',
    '/work/a/b/SITE',
  ]);
});

it('goes eight levels down and no further', async () => {
  const levels: Record<string, string[]> = {};
  let at = '/work';
  for (let i = 1; i <= 9; i++) {
    levels[at] = [`d${i}`, 'site'];
    at += `/d${i}`;
  }
  const found = paths(await searchFolders(q, tree(levels)));
  expect(found).toHaveLength(8);
  expect(found.at(-1)).toBe('/work/d1/d2/d3/d4/d5/d6/d7/site');
});

it('stops at 200 results and says there are more', async () => {
  const io = tree({ '/work': Array.from({ length: 201 }, (_, i) => `site${i}`) });
  const { reply } = await searchFolders(q, io);
  expect(reply).toMatchObject({ ok: true, value: { truncated: true } });
  expect(reply.ok && reply.value.matches).toHaveLength(200);
});

it('returns what it found when ten seconds are over', async () => {
  vi.useFakeTimers();
  let n = 0;
  const io = tree(
    {},
    {
      readdir: async (path) => {
        if (path !== '/work') await new Promise((resolve) => setTimeout(resolve, 900));
        return [entry('site'), ...Array.from({ length: 40 }, () => entry(`d${n++}`))];
      },
    },
  );
  const search = searchFolders(q, io);
  await vi.advanceTimersByTimeAsync(10_000);
  const { reply } = await search;
  expect(reply).toMatchObject({ ok: true, value: { truncated: true } });
  expect(reply.ok && reply.value.matches.length).toBeGreaterThan(0);
});

it('skips hidden folders unless they are shown, and never enters a link', async () => {
  const io = tree({
    '/work': ['.cache', 'loop@'],
    '/work/.cache': ['site'],
    '/work/loop': ['site'],
  });
  expect(paths(await searchFolders(q, io))).toEqual([]);
  expect(paths(await searchFolders({ ...q, hidden: true }, io))).toEqual(['/work/.cache/site']);
});

it('skips blocked folders for another person', async () => {
  const io = tree({ '/work': ['.ssh', 'site'], '/work/.ssh': ['site'] });
  const other = { ...q, hidden: true, files: 'filtered' } as const;
  expect(paths(await searchFolders(other, io))).toEqual(['/work/site']);
  expect(paths(await searchFolders({ ...other, under: '/work/.ssh' }, io))).toBe('blocked');
});

it('carries on past a folder it cannot open or that never answers', async () => {
  vi.useFakeTimers();
  const base = tree({ '/work': ['dead', 'ok', 'shut'], '/work/ok': ['site'] });
  const io: FolderIo = {
    ...base,
    readdir: (path) =>
      path === '/work/dead'
        ? new Promise(() => {})
        : path === '/work/shut'
          ? Promise.reject(failure('EACCES'))
          : base.readdir(path),
  };
  const search = searchFolders(q, io);
  await vi.advanceTimersByTimeAsync(1000);
  expect(paths(await search)).toEqual(['/work/ok/site']);
  expect((await search).stuck).toBe(true);
});

it('marks a match it cannot open as denied', async () => {
  const base = tree({ '/work': ['site'] });
  const io: FolderIo = { ...base, open: () => Promise.reject(failure('EACCES')) };
  expect((await searchFolders(q, io)).reply).toMatchObject({
    value: { matches: [{ path: '/work/site', access: 'denied' }] },
  });
});
