import { describe, expect, it } from 'vitest';
import { listFolders } from '../../server/network/folder-list';

function fixture(home: string, entries: string[], links = new Map<string, string>()) {
  const folders = new Set(entries);
  const paths = new Set([home, ...entries, ...links.keys(), `${home}/file`, `${home}/private`]);
  const opens: string[] = [];
  const io = {
    home,
    async realpath(path: string) {
      if (!paths.has(path)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      if (path.endsWith('/private'))
        throw Object.assign(new Error('unreadable'), { code: 'EACCES' });
      return links.get(path) ?? path;
    },
    async stat(path: string) {
      return { isDirectory: () => path === home || folders.has(path) };
    },
    async readdir(path: string) {
      opens.push(path);
      return [...paths]
        .filter((candidate) => candidate.startsWith(`${path}/`))
        .map((candidate) => candidate.slice(path.length + 1))
        .filter((name) => !name.includes('/'));
    },
  };
  return { io, opens };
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
    const { io, opens } = fixture(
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
