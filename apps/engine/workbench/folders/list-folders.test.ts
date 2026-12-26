import { FOLDER_FIRST } from '@conduit/protocol/network/folders';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFolder, type FolderIo, listFolders } from './list-folders';

const directory = (name: string, link = false) => ({
  name,
  isDirectory: () => !link,
  isSymbolicLink: () => link,
});
const failure = (code: string) => Object.assign(new Error(code), { code });

function io(over: Partial<FolderIo> = {}): FolderIo {
  const home = over.home ?? '/work';
  return {
    profile: '/private/engine',
    home,
    platform: /^[A-Z]:/.test(home) ? 'win32' : 'linux',
    realpath: async (path) => path,
    stat: async () => ({ isDirectory: () => true }),
    readdir: async () => [directory('東京 team')],
    open: async () => {},
    mkdir: async () => {},
    ...over,
  };
}
const mine = { hidden: false, files: 'owner', roots: null } as const;
const theirs = { ...mine, files: 'filtered' } as const;

afterEach(() => vi.useRealTimers());

describe('a folder of many', () => {
  const names = Array.from({ length: 1000 }, (_, i) => `sample-${String(i).padStart(4, '0')}`);

  it('sends the names once the first screenful is checked, not after checking them all', async () => {
    const open = vi.fn(async () => {});
    const target = io({ readdir: async () => names.map((name) => directory(name)), open });
    const { reply } = await listFolders({ ...mine, roots: ['/'], path: '/work' }, target);
    expect(reply.ok && reply.value.entries.map((e) => e.name)).toEqual(names);
    expect(open).toHaveBeenCalledTimes(FOLDER_FIRST);
  });

  it('still keeps blocked names and drops links that are not folders, however far down', async () => {
    const target = io({
      profile: '/work/zz-private',
      readdir: async () => [
        ...names.map((name) => directory(name)),
        directory('zz-file', true),
        directory('zz-private'),
      ],
      open: async (path) => {
        if (path.endsWith('zz-file')) throw failure('ENOTDIR');
      },
    });
    const { reply } = await listFolders({ ...theirs, roots: ['/'], path: '/work' }, target);
    const after = reply.ok ? reply.value.entries.slice(names.length) : [];
    expect(after.map((e) => [e.name, e.access])).toEqual([['zz-private', 'blocked']]);
  });
});

describe('opening a folder', () => {
  it.each([
    ['ENOENT', 'not-found'],
    ['ENOTDIR', 'not-a-folder'],
    ['EACCES', 'denied'],
    ['EPERM', 'denied'],
    ['EIO', 'timeout'],
  ])('each failure has its own error: %s', async (code, error) => {
    const target = io({ readdir: () => Promise.reject(failure(code)) });
    expect((await listFolders({ ...mine, path: '/work/target' }, target)).reply).toEqual({
      ok: false,
      error,
    });
  });

  it('recognizes a missing path during resolution, before enumeration', async () => {
    const target = io({
      realpath: () => Promise.reject(failure('ENOENT')),
      readdir: () => Promise.reject(new Error('must not enumerate')),
    });
    expect((await listFolders({ ...mine, path: '/work/deleted' }, target)).reply).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('distinguishes a regular file from a missing path', async () => {
    const target = io({ stat: async () => ({ isDirectory: () => false }) });
    expect((await listFolders({ ...mine, path: '/work/file' }, target)).reply).toEqual({
      ok: false,
      error: 'not-a-folder',
    });
  });

  it('explains a blocked location to another person without touching it', async () => {
    const never = () => Promise.reject(new Error('must never touch a blocked folder'));
    const target = io({ realpath: never, stat: never, readdir: never });
    expect((await listFolders({ ...theirs, path: '/work/.ssh' }, target)).reply).toEqual({
      ok: false,
      error: 'blocked',
    });
  });

  it('refuses another person a link that resolves to a blocked folder', async () => {
    const target = io({ realpath: async () => '/other/.ssh' });
    const { reply } = await listFolders({ ...theirs, path: '/work/link' }, target);
    expect(reply).toEqual({ ok: false, error: 'blocked' });
  });

  it('opens a blocked location for the owner', async () => {
    const { reply } = await listFolders({ ...mine, path: '/work/.ssh' }, io());
    expect(reply).toMatchObject({ ok: true, value: { path: '/work/.ssh' } });
  });

  it('opens a folder under home written the Windows way', async () => {
    const reply = async (path: string, home: string) =>
      (await listFolders({ ...mine, path }, io({ home }))).reply;
    expect(await reply('~\\src', 'C:\\Users\\ana')).toMatchObject({
      ok: true,
      value: { path: 'C:\\Users\\ana\\src' },
    });
    expect(await reply('~\\src', '/home/ana')).toEqual({ ok: false, error: 'not-found' });
  });

  it.each([
    ['darwin', '/Users/ana', '~/Repo link', '/Users/ana/Repo link', '/Volumes/Dev/東京 team'],
    ['win32', 'C:\\Users\\ana', '~\\Repo link', 'C:\\Users\\ana\\Repo link', 'D:\\Dev\\東京 team'],
  ] as const)(
    'uses %s path rules for a link from home to a spaced Unicode folder',
    async (platform, home, path, asked, real) => {
      const realpath = vi.fn(async () => real);
      const readdir = vi.fn(async () => []);
      const { reply } = await listFolders(
        { ...mine, path, roots: [] },
        io({ platform, home, realpath, readdir }),
      );
      expect(realpath).toHaveBeenCalledWith(asked);
      expect(readdir).toHaveBeenCalledWith(real);
      expect(reply).toMatchObject({ ok: true, value: { path: real } });
    },
  );

  it('calls a path no disk can hold not found, instead of a disk that is slow', async () => {
    const realpath = () => Promise.reject(failure('ERR_INVALID_ARG_VALUE'));
    expect((await listFolders({ ...mine, path: '/a\0b' }, io({ realpath }))).reply).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('refuses a relative path before touching the disk', async () => {
    const target = io({ realpath: () => Promise.reject(new Error('must not resolve')) });
    for (const path of ['a', '../a', 'C:\\Users'])
      expect((await listFolders({ ...mine, path }, target)).reply).toEqual({
        ok: false,
        error: 'not-found',
      });
  });

  it.each([
    ['~', '/work'],
    ['~/notes', '/work/notes'],
  ])('reads %s from home', async (path, opened) => {
    expect((await listFolders({ ...mine, path }, io())).reply).toMatchObject({
      value: { path: opened },
    });
  });

  it('lets a fault that is not about the disk escape', async () => {
    const target = io({ readdir: () => Promise.reject(new TypeError('unexpected')) });
    await expect(listFolders({ ...mine, path: null }, target)).rejects.toThrow('unexpected');
  });
});

describe('listing a folder', () => {
  it.each([
    ['/', '/東京 team', ['/']],
    ['D:\\', 'D:\\東京 team', ['C:\\', 'D:\\']],
  ])('returns machine-built paths at root %s', async (home, path, roots) => {
    const target = io({
      home,
      open: async (p) => {
        if (/^[A-Z]:\\$/.test(p) && !['C:\\', 'D:\\'].includes(p)) throw failure('ENOENT');
      },
    });
    expect((await listFolders({ ...mine, path: null }, target)).reply).toEqual({
      ok: true,
      value: {
        path: home,
        parent: null,
        home,
        roots,
        entries: [{ name: '東京 team', path, access: 'ok' }],
        truncated: false,
      },
    });
  });

  it('uses the roots it is given instead of asking every drive again', async () => {
    const opened: string[] = [];
    const target = io({
      home: 'D:\\',
      readdir: async () => [],
      open: async (p) => void opened.push(p),
    });
    const { reply } = await listFolders({ ...mine, path: null, roots: ['D:\\'] }, target);
    expect(reply).toMatchObject({ value: { roots: ['D:\\'] } });
    expect(opened).toEqual([]);
  });

  it('hides dot folders by default and explains unavailable children without leaking targets', async () => {
    const target = io({
      readdir: async () => [
        directory('.hidden'),
        directory('Private'),
        directory('Shortcut', true),
      ],
      realpath: async (path) => (path === '/work/Shortcut' ? '/other/.ssh' : path),
      open: async (path) => {
        if (path === '/work/Private') throw failure('EACCES');
      },
    });
    const { reply } = await listFolders({ ...theirs, path: null }, target);
    expect(reply).toMatchObject({
      value: {
        entries: [
          { name: 'Private', path: '/work/Private', access: 'denied' },
          { name: 'Shortcut', path: '/work/Shortcut', access: 'blocked' },
        ],
      },
    });
    expect(JSON.stringify(reply)).not.toContain('/other');
  });

  it("lists a folder refused to another person as blocked, and as ok for the owner's own client", async () => {
    const target = io({ readdir: async () => [directory('.ssh'), directory('site')] });
    const access = async (files: 'owner' | 'filtered') => {
      const { reply } = await listFolders({ path: null, hidden: true, files, roots: null }, target);
      return reply.ok && reply.value.entries.map((e) => [e.name, e.access]);
    };
    expect(await access('filtered')).toEqual([
      ['.ssh', 'blocked'],
      ['site', 'ok'],
    ]);
    expect(await access('owner')).toEqual([
      ['.ssh', 'ok'],
      ['site', 'ok'],
    ]);
  });

  it('lists a child that fails with EIO as denied', async () => {
    const target = io({
      readdir: async () => [directory('bad'), directory('good')],
      open: async (path) => {
        if (path === '/work/bad') throw failure('EIO');
      },
    });
    expect((await listFolders({ ...mine, path: null }, target)).reply).toMatchObject({
      value: {
        entries: [
          { name: 'bad', access: 'denied' },
          { name: 'good', access: 'ok' },
        ],
      },
    });
  });

  it('does not let one child that never answers hold the list', async () => {
    vi.useFakeTimers();
    const target = io({
      readdir: async () => [directory('dead'), directory('good')],
      open: (path) => (path === '/work/dead' ? new Promise(() => {}) : Promise.resolve()),
    });
    const listing = listFolders({ ...mine, path: null }, target);
    await vi.advanceTimersByTimeAsync(1000);
    const { reply, stuck } = await listing;
    expect(reply).toMatchObject({
      value: {
        entries: [
          { name: 'dead', access: 'denied' },
          { name: 'good', access: 'ok' },
        ],
      },
    });
    expect(stuck).toBe(true);
  });

  it('answers within 5 s when hundreds of children never do, and asks no more of the disk', async () => {
    vi.useFakeTimers();
    const names = Array.from({ length: 400 }, (_, i) => String(i).padStart(3, '0'));
    const opened: string[] = [];
    const disk = io({
      // Links, which are checked however far down the list they are.
      readdir: async () => names.map((name) => directory(name, true)),
      open: (p) => {
        opened.push(p);
        return p === '/work/000' ? Promise.resolve() : new Promise(() => {});
      },
    });
    const listing = listFolders({ ...mine, path: '/work' }, disk);
    let done = false;
    void listing.then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(done).toBe(true);
    const { reply } = await listing;
    expect(reply.ok && reply.value.entries.map((e) => e.access)).toEqual(
      names.map((_, i) => (i === 0 ? 'ok' : 'denied')),
    );
    const asked = opened.length;
    expect(asked).toBeLessThanOrEqual(5 * 32 + 1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(opened).toHaveLength(asked);
  });

  it('follows a link to a folder and leaves out one to a file, to itself or to nothing', async () => {
    const codes: Record<string, string> = { file: 'ENOTDIR', self: 'ELOOP', gone: 'ENOENT' };
    const target = io({
      readdir: async () => ['folder', 'file', 'self', 'gone'].map((n) => directory(n, true)),
      open: async (path) => {
        const code = codes[path.slice('/work/'.length)];
        if (code) throw failure(code);
      },
    });
    const { reply } = await listFolders({ ...mine, path: null }, target);
    expect(reply.ok && reply.value.entries).toEqual([
      { name: 'folder', path: '/work/folder', access: 'ok' },
    ]);
  });

  it('keeps spaces, Arabic, Japanese and a POSIX backslash in names', async () => {
    const names = ['my work', 'مشاريع', '東京', 'a\\b'];
    const target = io({ readdir: async () => names.map((n) => directory(n)) });
    const { reply } = await listFolders({ ...mine, path: null }, target);
    const entries = reply.ok ? reply.value.entries : [];
    expect(new Set(entries.map((e) => e.path))).toEqual(new Set(names.map((n) => `/work/${n}`)));
  });

  it('lists folders only and says when there are more than 5,000', async () => {
    const many = Array.from({ length: 5001 }, (_, i) => directory(`f${i}`));
    const file = { name: 'a.txt', isDirectory: () => false, isSymbolicLink: () => false };
    const target = io({ readdir: async () => [file, ...many] });
    const { reply } = await listFolders({ ...mine, path: null }, target);
    expect(reply).toMatchObject({ value: { truncated: true } });
    expect(reply.ok && reply.value.entries.length).toBe(5000);
    expect(reply.ok && reply.value.entries[2].name).toBe('f2');
  });

  it('checks 1,000 folders at 5 ms each within 300 ms, 32 at a time', async () => {
    vi.useFakeTimers();
    let active = 0;
    let peak = 0;
    const target = io({
      readdir: async () => Array.from({ length: 1000 }, (_, i) => directory(String(i))),
      open: async () => {
        peak = Math.max(peak, ++active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active--;
      },
    });
    const started = Date.now();
    let took = Number.POSITIVE_INFINITY;
    const listing = listFolders({ ...mine, path: null }, target).then(() => {
      took = Date.now() - started;
    });
    await vi.advanceTimersByTimeAsync(6000);
    await listing;
    expect(took).toBeLessThan(300);
    expect(peak).toBe(32);
  });
});

describe('making a folder', () => {
  const make = (
    name: string,
    over: Partial<FolderIo> = {},
    files: 'owner' | 'filtered' = 'owner',
  ) => createFolder({ parent: over.home ?? '/work', name, files }, io(over));

  it.each(['a/b', '..', '.', '', 'a\0b', ' '])('refuses the name %j', async (name) => {
    const mkdir = vi.fn(async () => {});
    expect((await make(name, { mkdir })).reply).toEqual({ ok: false, error: 'bad-name' });
    expect(mkdir).not.toHaveBeenCalled();
  });

  it.each(['a\\b', 'a:b', 'con', 'LPT1.txt', 'end.', 'end '])(
    'refuses %j on Windows',
    async (name) => {
      expect((await make(name, { home: 'D:\\' })).reply).toEqual({ ok: false, error: 'bad-name' });
    },
  );

  it('says when the name is taken', async () => {
    const mkdir = () => Promise.reject(failure('EEXIST'));
    expect((await make('site', { mkdir })).reply).toEqual({ ok: false, error: 'exists' });
  });

  it('returns the entry it made', async () => {
    const mkdir = vi.fn(async () => {});
    expect((await make('東京 team', { mkdir })).reply).toEqual({
      ok: true,
      value: { name: '東京 team', path: '/work/東京 team', access: 'ok' },
    });
    expect(mkdir).toHaveBeenCalledWith('/work/東京 team');
  });

  it('never makes a blocked folder for another person', async () => {
    const mkdir = vi.fn(async () => {});
    expect((await make('.ssh', { mkdir }, 'filtered')).reply).toEqual({
      ok: false,
      error: 'blocked',
    });
    expect(mkdir).not.toHaveBeenCalled();
  });
});
it('filters custom profile paths and their aliases without hiding shared project metadata', async () => {
  const disk = io({
    profile: '/private/engine',
    realpath: async (p) => (p === '/alias' ? '/private/engine/cache' : p),
  });
  for (const path of ['/private/engine', '/alias']) {
    expect((await listFolders({ ...theirs, path }, disk)).reply).toEqual({
      ok: false,
      error: 'blocked',
    });
  }
  expect((await listFolders({ ...theirs, path: '/work/.conduit/network' }, disk)).reply.ok).toBe(
    true,
  );
});
