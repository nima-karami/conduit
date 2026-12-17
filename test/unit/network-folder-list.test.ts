import { describe, expect, it } from 'vitest';
import { listFolders } from '../../server/network/folder-list';

const entry = (name: string, directory: boolean, symlink = false) => ({
  name,
  isDirectory: () => directory,
  isSymbolicLink: () => symlink,
});

function fixture(home: string, entries: string[], links = new Map<string, string>()) {
  const folders = new Set(entries);
  const paths = new Set([home, ...entries, ...links.keys(), `${home}/file`, `${home}/private`]);
  const opens: string[] = [];
  const resolved: string[] = [];
  const io = {
    home,
    async realpath(path: string) {
      resolved.push(path);
      if (!paths.has(path)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      if (path.endsWith('/private'))
        throw Object.assign(new Error('unreadable'), { code: 'EACCES' });
      return links.get(path) ?? path;
    },
    async stat(path: string) {
      return { isDirectory: () => path === home || folders.has(path) };
    },
    async readdir(path: string, options: { withFileTypes: true }) {
      expect(options).toEqual({ withFileTypes: true });
      opens.push(path);
      return [...paths]
        .filter((candidate) => candidate.startsWith(`${path}/`))
        .map((candidate) => candidate.slice(path.length + 1))
        .filter((name) => !name.includes('/'))
        .map((name) => entry(name, folders.has(`${path}/${name}`), links.has(`${path}/${name}`)));
    },
  };
  return { io, opens, resolved };
}

describe('linked folder listing', () => {
  it('returns folders only, sorted, and reports a truncated list', async () => {
    const many = Array.from(
      { length: 1001 },
      (_, i) => `/home/folder-${String(i).padStart(4, '0')}`,
    );
    const { io } = fixture('/home', many.reverse());
    const result = await listFolders(null, io);
    expect(result).toEqual({
      path: '/home',
      parent: '/',
      truncated: true,
      names: Array.from({ length: 1000 }, (_, i) => `folder-${String(i).padStart(4, '0')}`),
    });
  });

  it('neither lists nor opens denied folders or links to them', async () => {
    const { io, opens, resolved } = fixture(
      '/home',
      ['/home/work', '/home/.ssh', '/home/.env.local'],
      new Map([
        ['/home/alias', '/home/.ssh'],
        ['/home/shared', '/home/work'],
      ]),
    );
    await expect(listFolders(null, io)).resolves.toMatchObject({
      names: ['shared', 'work'],
      truncated: false,
    });
    for (const denied of ['/home/.ssh', '/home/alias', '/home/.env.local']) {
      await expect(listFolders(denied, io)).resolves.toBeNull();
    }
    expect(opens).toEqual(['/home']);
    expect(resolved).not.toContain('/home/.ssh');
    expect(resolved).not.toContain('/home/.env.local');
  });

  it.each(['/home/file', '/home/missing', '/home/private'])('returns null for %s', async (path) => {
    const { io } = fixture('/home', []);
    await expect(listFolders(path, io)).resolves.toBeNull();
  });

  it('opens home from null and gives a Windows drive root no parent on any host', async () => {
    const root = 'C:\\';
    const { io } = fixture(root, []);
    await expect(listFolders(null, io)).resolves.toEqual({
      path: root,
      parent: null,
      names: [],
      truncated: false,
    });
  });
});

it('finds a directory after 50,000 ordinary files without resolving any files', async () => {
  const { io, resolved } = fixture('/home', ['/home/z-dir']);
  io.readdir = async () => [
    ...Array.from({ length: 50_000 }, (_, i) => entry(`file-${i}`, false)),
    entry('z-dir', true),
  ];
  expect(await listFolders(null, io)).toMatchObject({ names: ['z-dir'], truncated: false });
  expect(resolved).toEqual(['/home', '/home/z-dir']);
});

it('sorts candidates before limiting resolutions and indicates truncation', async () => {
  const { io, resolved } = fixture('/home', ['/home/a-dir']);
  io.readdir = async () => [
    ...Array.from({ length: 4096 }, (_, i) => entry(`link-${i}`, false, true)),
    entry('a-dir', true),
  ];
  expect(await listFolders(null, io)).toMatchObject({ names: ['a-dir'], truncated: true });
  expect(resolved[1]).toBe('/home/a-dir');
  expect(resolved).toHaveLength(4097);
});

it('rejects a relative target before resolving it', async () => {
  const { io, resolved } = fixture('/home', [], new Map([['a', '/home']]));
  await expect(listFolders('a', io)).resolves.toBeNull();
  expect(resolved).toEqual([]);
});

it('rejects names that the directory enumeration cannot return as a leaf', async () => {
  const { io, resolved } = fixture('/home', ['/home/work/nested']);
  io.readdir = async () => [entry('work/nested', true)];
  await expect(listFolders(null, io)).resolves.toMatchObject({ names: [] });
  expect(resolved).toEqual(['/home']);
});

it('rejects a path whose canonical case reveals a deny-listed directory', async () => {
  const { io } = fixture('/home', ['/home/.ssh'], new Map([['/home/.SSH', '/home/.ssh']]));
  await expect(listFolders('/home/.SSH', io)).resolves.toBeNull();
  await expect(listFolders(null, io)).resolves.toMatchObject({ names: [] });
});

it.each([
  new TypeError('unexpected'),
  Object.assign(new Error('descriptor limit'), { code: 'EMFILE' }),
])('propagates an unexpected IO failure from both folder reads and resolution', async (failure) => {
  const { io } = fixture('/home', []);
  await expect(
    listFolders(null, {
      ...io,
      readdir: async () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
  await expect(
    listFolders(null, {
      ...io,
      realpath: async () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
});
