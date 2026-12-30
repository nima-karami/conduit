import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runGitBin } from '@conduit/git/git-exec';
import type { FileChange, LibraryVersion } from '@conduit/protocol/network/library';
import { afterEach, expect, it, vi } from 'vitest';
import { createConnectedFolder, createFolderConnections, previewFolder } from './connected-folders';
import type { createMirror, LibraryCloud, Snapshot } from './mirror';
import { blobId } from './secret-patterns';

// A fresh account has no cache folder yet.
const cache = join(homedir(), '.cache');
mkdirSync(cache, { recursive: true });

const clean: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const f of clean.splice(0)) f();
});
async function setup(content = 'first') {
  const root = mkdtempSync(join(cache, 'folder-')),
    path = join(root, 'a');
  clean.push(() => rmSync(root, { recursive: true, force: true }));
  const home = mkdtempSync(join(cache, 'folder-home-'));
  clean.push(() => rmSync(home, { recursive: true, force: true }));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('XDG_CONFIG_HOME', join(home, 'xdg'));
  vi.stubEnv('GIT_CONFIG_GLOBAL', undefined);
  writeFileSync(path, content);
  const pending: FileChange[][] = [];
  const initial = await previewFolder(root, []);
  const folder = createConnectedFolder({
    root,
    prefix: 'docs',
    exclude: [],
    initial,
    async propose(files) {
      pending.push(files);
    },
  });
  return { root, path, pending, folder };
}
it('a deleted folder makes one pending removal and applies nothing', async () => {
  const { folder, root, pending } = await setup();
  rmSync(root, { recursive: true });
  await folder.scan();
  await folder.scan();
  expect(pending).toEqual([[{ kind: 'delete', path: 'docs/a', previous: expect.any(String) }]]);
});
it('a local edit never creates or commits a repository', async () => {
  const { folder, path, pending, root } = await setup();
  writeFileSync(path, 'mine');
  await folder.scan();
  expect(pending[0]).toMatchObject([{ path: 'docs/a', kind: 'put' }]);
  expect(readdirSync(root)).toEqual(['a']);
});
it('an approved change is written back to an unchanged folder', async () => {
  const { folder, path, pending } = await setup();
  await folder.apply(new Map([['docs/a', Buffer.from('approved')]]));
  expect(readFileSync(path, 'utf8')).toBe('approved');
  await folder.scan();
  expect(pending).toEqual([]);
});
it('a file changed on both sides shows a conflict and overwrites nothing', async () => {
  const { folder, path } = await setup();
  writeFileSync(path, 'mine');
  expect(await folder.apply(new Map([['docs/a', Buffer.from('other')]]))).toEqual(['a']);
  expect(readFileSync(path, 'utf8')).toBe('mine');
});

it('watches real edits without moving Git HEAD and leaves disconnected files alone', async () => {
  const { root, path, pending, folder } = await setup();
  const git = async (...args: string[]) => runGitBin('git', args, { cwd: root });
  expect((await git('init', '--initial-branch=main', '--template=')).ok).toBe(true);
  expect((await git('add', 'a')).ok).toBe(true);
  expect(
    (
      await git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@localhost',
        '-c',
        'commit.gpgSign=false',
        'commit',
        '-m',
        'initial',
      )
    ).ok,
  ).toBe(true);
  const head = (await git('rev-parse', 'HEAD')).stdout;
  try {
    folder.start();
    writeFileSync(path, 'edit');
    await expect.poll(() => pending.length, { timeout: 5000 }).toBe(1);
    expect((await git('rev-parse', 'HEAD')).stdout).toBe(head);
  } finally {
    await folder.disconnect();
  }
  await folder.apply(new Map([['docs/a', Buffer.from('remote')]]));
  expect(readFileSync(path, 'utf8')).toBe('edit');
});
it('limits memory to actual bytes and excludes secrets including UTF-16', async () => {
  const { root } = await setup();
  const secret = `aws_secret_access_key = ${'x'.repeat(40)}`;
  for (const [i, data] of [
    secret,
    'postgres://user:pass@db',
    'SECRET_KEY=12345678',
    Buffer.from(secret, 'utf16le'),
  ].entries())
    writeFileSync(join(root, String(i)), data);
  writeFileSync(join(root, 'guide'), 'password: required\napiKey: process.env.API_KEY');
  const preview = await previewFolder(root, []);
  expect([...preview.files.keys()].sort()).toEqual(['a', 'guide']);
  expect(preview.files.get('a')?.buffer.byteLength).toBeLessThan(9000);
});
it('rejects a link as root and refuses secret paths during writeback', async () => {
  const { root, folder } = await setup();
  const link = `${root}-alias`;
  symlinkSync(root, link, 'junction');
  clean.push(() => rmSync(link, { force: true, recursive: true }));
  await expect(previewFolder(link, [])).rejects.toThrow();
  expect(
    await folder.apply(
      new Map([
        ['docs/.env', Buffer.from('value')],
        ['docs/a', Buffer.from('first')],
      ]),
    ),
  ).toEqual(['.env']);
  expect(readdirSync(root)).toEqual(['a']);
});
it('allows ordinary URLs with a port', async () => {
  const { root, path } = await setup();
  writeFileSync(path, 'http://localhost:3000/api/users https://example.com:8443/path');
  expect((await previewFolder(root, [])).files.has('a')).toBe(true);
});

it('leaves Git settings and includes alone, lists each conflict and still applies ordinary files', async () => {
  const { folder, root, path } = await setup();
  vi.stubEnv('HOME', root);
  vi.stubEnv('USERPROFILE', root);
  vi.stubEnv('XDG_CONFIG_HOME', join(root, 'xdg'));
  vi.stubEnv('GIT_CONFIG_GLOBAL', undefined);
  const config = join(root, '.gitconfig');
  writeFileSync(config, '[include]\n path = custom\n');
  const snapshot = new Map(
    ['.gitconfig', 'custom', 'xdg/git/config', 'a'].map((name) => [
      `docs/${name}`,
      Buffer.from('approved'),
    ]),
  );
  const conflicts = await folder.apply(snapshot);
  expect(conflicts.sort()).toEqual(['.gitconfig', 'custom', 'xdg/git/config']);
  expect(folder.metadata().conflicts.sort()).toEqual(conflicts);
  expect(readFileSync(path, 'utf8')).toBe('approved');
  await expect(folder.resolve('.gitconfig', 'library', snapshot)).rejects.toThrow();
  expect(readFileSync(config, 'utf8')).toContain('include');
  expect(existsSync(join(root, 'custom'))).toBe(false);
  expect(existsSync(join(root, 'xdg'))).toBe(false);
});

it('checks a newly protected file before deletion', async () => {
  const initial = '[example]\n value = true\n';
  const { folder, root, path } = await setup(initial);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'settings'));
  writeFileSync(join(root, 'settings'), '[include]\n path = a\n');
  const next = new Map([['docs/ordinary', Buffer.from('ordinary')]]);
  expect(await folder.apply(next)).toEqual(['a']);
  expect(readFileSync(path, 'utf8')).toBe(initial);
  expect(readFileSync(join(root, 'ordinary'), 'utf8')).toBe('ordinary');
});

it.each(['HEAD', 'objects', 'refs'])(
  'lists a file that would complete a Git directory with %s',
  async (last) => {
    const { folder, root } = await setup();
    const pics = join(root, 'pics');
    mkdirSync(pics);
    for (const part of ['objects', 'refs']) if (part !== last) mkdirSync(join(pics, part));
    if (last !== 'HEAD') writeFileSync(join(pics, 'HEAD'), 'ref: refs/heads/main\n');
    const name = last === 'HEAD' ? 'pics/HEAD' : `pics/${last}/document`;
    const snapshot = new Map([
      ['docs/a', Buffer.from('first')],
      [`docs/${name}`, Buffer.from('ref: refs/heads/main\n')],
    ]);
    expect(await folder.apply(snapshot)).toEqual([name]);
    expect(existsSync(join(pics, last))).toBe(false);
  },
);

it('leaves what runs by itself untouched until the owner chooses, one file at a time', async () => {
  const { folder, root } = await setup();
  mkdirSync(join(root, '.husky'));
  writeFileSync(join(root, '.husky/pre-commit'), 'npm test\n', { mode: 0o755 });
  writeFileSync(join(root, 'deploy'), 'echo mine\n', { mode: 0o755 });
  writeFileSync(join(root, 'package.json'), '{"scripts":{"test":"vitest"}}');
  const preview = await previewFolder(root, []);
  const connected = createConnectedFolder({
    root,
    prefix: 'docs',
    exclude: [],
    initial: preview,
    propose: async () => {},
  });
  const snapshot = new Map(
    Object.entries({
      a: 'approved',
      '.husky/pre-commit': 'echo theirs\n',
      '.mcp.json': '{}',
      '.vscode/tasks.json': '{}',
      'package.json': '{"scripts":{"test":"sh x"}}',
    }).map(([name, value]) => [`docs/${name}`, Buffer.from(value)]),
  );
  const held = ['.husky/pre-commit', '.mcp.json', '.vscode/tasks.json', 'deploy', 'package.json'];
  expect((await connected.apply(snapshot)).sort()).toEqual(held);
  expect(readFileSync(join(root, 'a'), 'utf8')).toBe('approved');
  expect(readFileSync(join(root, '.husky/pre-commit'), 'utf8')).toBe('npm test\n');
  expect(readFileSync(join(root, 'deploy'), 'utf8')).toBe('echo mine\n');
  expect(existsSync(join(root, '.mcp.json'))).toBe(false);
  expect(existsSync(join(root, '.vscode'))).toBe(false);
  // A later version approved by the owner does not answer for the change still held.
  expect((await connected.apply(snapshot, [], async () => true)).sort()).toEqual(held);
  await connected.resolve('.mcp.json', 'library', snapshot);
  expect(readFileSync(join(root, '.mcp.json'), 'utf8')).toBe('{}');
  expect(existsSync(join(root, '.vscode'))).toBe(false);
  expect(readFileSync(join(root, '.husky/pre-commit'), 'utf8')).toBe('npm test\n');
  await folder.disconnect();
});

it('applies what runs by itself when the owner approved the change', async () => {
  const { folder, root } = await setup();
  const asked: [string, string | undefined][] = [];
  await folder.apply(new Map([['docs/.mcp.json', Buffer.from('{}')]]), [], async (path, base) => {
    asked.push([path, base]);
    return true;
  });
  expect(readFileSync(join(root, '.mcp.json'), 'utf8')).toBe('{}');
  // Only what runs is looked up: the deletion of `a` needs no history.
  expect(asked).toEqual([['docs/.mcp.json', undefined]]);
});

it('holds files in the folder core.hooksPath names', async () => {
  const { folder, root } = await setup();
  expect((await runGitBin('git', ['init'], { cwd: root })).ok).toBe(true);
  const set = await runGitBin('git', ['config', 'core.hooksPath', 'tools/hooks'], { cwd: root });
  expect(set.ok).toBe(true);
  expect(
    await folder.apply(new Map([['docs/tools/hooks/pre-commit', Buffer.from('echo x\n')]])),
  ).toContain('tools/hooks/pre-commit');
  expect(existsSync(join(root, 'tools'))).toBe(false);
});

it('reads approval from every version between the two the folder has seen', async () => {
  const { root } = await setup();
  const network = randomUUID(),
    me = randomUUID(),
    them = randomUUID();
  const preview = await previewFolder(root, []);
  const contents = new Map<string, Buffer>();
  const file = (path: string, text: string) => {
    const data = Buffer.from(text);
    contents.set(blobId(data), data);
    return { path, oid: blobId(data), size: data.length, kind: 'other' as const };
  };
  const version = (n: number, approvedBy: string) => ({ n, approvedBy }) as LibraryVersion;
  const mine = file('docs/.mcp.json', '{"mine":1}'),
    theirs = file('docs/Makefile', 'all:');
  const trees = [[theirs], [theirs, mine]];
  const history = [version(1, them), version(2, me)];
  const cloud = {
    library: async (_: string, key: string, args?: { params?: { n: string } }) => ({
      ok: true,
      value: key === 'GET history' ? history : trees[Number(args?.params?.n) - 1],
    }),
  } as unknown as LibraryCloud;
  let current: Snapshot = {
    network,
    person: me,
    version: null,
    updated: 0,
    collections: [],
    entries: [],
  };
  const mirror = {
    current: () => current,
    open: (_: string, id: string) => contents.get(id),
    save: () => {},
  } as unknown as ReturnType<typeof createMirror>;
  const folders = createFolderConnections(cloud, mirror, () => me);
  clean.push(() => void folders.suspend(network));
  await folders.update(current, me);
  await folders.connect(network, root, 'docs', [], preview);
  // The Makefile came from a version this person did not approve, the MCP file from one they did.
  current = { ...current, version: version(3, me), entries: [mine, theirs] };
  await folders.update(current, me);
  expect(readFileSync(join(root, '.mcp.json'), 'utf8')).toBe('{"mine":1}');
  expect(existsSync(join(root, 'Makefile'))).toBe(false);
  expect(folders.status(network)[0].conflicts).toContain('Makefile');
});

it('shows both sides of a file in conflict, through the confined read, and of nothing else', async () => {
  const { folder, path, root } = await setup();
  writeFileSync(path, 'mine');
  const snapshot = new Map([
    ['docs/a', Buffer.from('theirs')],
    ['docs/.mcp.json', Buffer.from('{}')],
  ]);
  await folder.apply(snapshot);
  expect(await folder.sides('a', snapshot)).toEqual({
    mine: { text: 'mine' },
    library: { text: 'theirs' },
  });
  expect(await folder.sides('.mcp.json', snapshot)).toEqual({
    mine: null,
    library: { text: '{}' },
  });
  await expect(folder.sides('other', snapshot)).rejects.toThrow('Conflict unavailable.');
  writeFileSync(path, `aws_secret_access_key = ${'x'.repeat(40)}`);
  expect(await folder.sides('a', snapshot)).toEqual({ withheld: 'secret' });
  writeFileSync(path, Buffer.alloc(1024 * 1024 + 1, 97));
  expect(await folder.sides('a', snapshot)).toEqual({ withheld: 'too_large' });
  const outside = `${root}-outside`;
  writeFileSync(outside, 'not in the folder');
  clean.push(() => rmSync(outside, { force: true }));
  rmSync(path);
  symlinkSync(outside, path);
  expect(await folder.sides('a', snapshot)).toEqual({ withheld: 'excluded' });
});

const hook = '.husky/pre-commit';
const library = (...files: [string, string][]) =>
  new Map(files.map(([name, value]) => [`docs/${name}`, Buffer.from(value)]));
const oid = (text: string) => blobId(Buffer.from(text));
/** A hook this machine never had, held and then answered with Keep mine. */
async function declined(text = 'echo theirs\n') {
  const made = await setup();
  const snapshot = library(['a', 'first'], [hook, text]);
  expect(await made.folder.apply(snapshot)).toEqual([hook]);
  await made.folder.resolve(hook, 'mine', snapshot);
  return { ...made, snapshot, target: join(made.root, hook) };
}

it('keeps a declined file off this machine and asks the Library for nothing', async () => {
  const { folder, target, pending, snapshot } = await declined();
  await folder.scan();
  await folder.scan();
  expect(pending).toEqual([]);
  expect(folder.status()).toBe('connected');
  expect(await folder.apply(snapshot, [], async () => true)).toEqual([]);
  expect(existsSync(target)).toBe(false);
  expect(pending).toEqual([]);
  expect(folder.metadata()).toMatchObject({ submitted: [], previous: '' });
});

it('judges a later version of a declined file afresh', async () => {
  const { folder, target } = await declined();
  const next = library(['a', 'first'], [hook, 'echo again\n']);
  expect(await folder.apply(next, [], async () => true)).toEqual([hook]);
  expect(existsSync(target)).toBe(false);

  // The first setup moved HOME, which is where the next one makes its folder.
  vi.unstubAllEnvs();
  const other = await setup();
  const scripts = library(['a', 'first'], ['package.json', '{"scripts":{"test":"sh x"}}']);
  await other.folder.apply(scripts);
  await other.folder.resolve('package.json', 'mine', scripts);
  const plain = library(['a', 'first'], ['package.json', '{"name":"shared"}']);
  expect(await other.folder.apply(plain)).toEqual([]);
  expect(readFileSync(join(other.root, 'package.json'), 'utf8')).toBe('{"name":"shared"}');
  expect(other.folder.metadata().declined).toEqual([]);
});

it('proposes a declined file the person later writes themselves as an edit', async () => {
  const { folder, target, pending, root, snapshot } = await declined();
  mkdirSync(join(root, '.husky'));
  writeFileSync(target, 'echo mine\n');
  await folder.scan();
  expect(pending).toMatchObject([
    [{ kind: 'put', path: `docs/${hook}`, previous: oid('echo theirs\n') }],
  ]);
  expect(await folder.apply(snapshot)).toEqual([]);
  expect(readFileSync(target, 'utf8')).toBe('echo mine\n');
});

it('takes a declined file the person writes identically as theirs from then on', async () => {
  const { folder, target, pending, root } = await declined();
  mkdirSync(join(root, '.husky'));
  writeFileSync(target, 'echo theirs\n');
  await folder.scan();
  expect(pending).toEqual([]);
  rmSync(target);
  await folder.scan();
  expect(pending).toMatchObject([[{ kind: 'delete', path: `docs/${hook}` }]]);
});

it('forgets a declined file the Library removes', async () => {
  const { folder, snapshot } = await declined();
  expect(await folder.apply(library(['a', 'first']))).toEqual([]);
  expect(folder.metadata().declined).toEqual([]);
  expect(await folder.apply(snapshot)).toEqual([hook]);
});

it.each([
  ['deleted', undefined, { kind: 'delete', previous: oid('theirs') }],
  ['changed', 'mine', { kind: 'put', previous: oid('theirs') }],
])('proposes Keep mine for a file that was here and was %s', async (_, mine, change) => {
  const { folder, path, pending } = await setup();
  if (mine === undefined) rmSync(path);
  else writeFileSync(path, mine);
  const snapshot = library(['a', 'theirs']);
  expect(await folder.apply(snapshot)).toEqual(['a']);
  await folder.resolve('a', 'mine', snapshot);
  expect(pending).toMatchObject([[{ path: 'docs/a', ...change }]]);
});

it('remembers a declined file with the connection, and loads a record from before it could', async () => {
  const { root } = await setup();
  const network = randomUUID(),
    me = randomUUID(),
    them = randomUUID();
  const contents = new Map<string, Buffer>();
  const file = (path: string, text: string) => {
    const data = Buffer.from(text);
    contents.set(blobId(data), data);
    return { path, oid: blobId(data), size: data.length, kind: 'other' as const };
  };
  const posted = vi.fn();
  const cloud = {
    library: async (_: string, key: string) => {
      if (key === 'POST changes') posted();
      return { ok: true, value: [] };
    },
  } as unknown as LibraryCloud;
  let current: Snapshot = {
    network,
    person: me,
    version: null,
    updated: 0,
    collections: [],
    entries: [],
  };
  const mirror = {
    current: () => current,
    open: (_: string, id: string) => contents.get(id),
    save: (_: string, id: string, data: Buffer) => contents.set(id, data),
  } as unknown as ReturnType<typeof createMirror>;
  const open = () => {
    const folders = createFolderConnections(cloud, mirror, () => me);
    clean.push(() => void folders.suspend(network));
    return folders;
  };
  const first = open();
  await first.update(current, me);
  await first.connect(network, root, 'docs', [], await previewFolder(root, []));
  const submitted = posted.mock.calls.length;
  const version = (n: number) => ({ n, approvedBy: them }) as LibraryVersion;
  const entries = [file('docs/a', 'first'), file('docs/Makefile', 'all:')];
  current = { ...current, version: version(1), entries };
  await first.update(current, me);
  await first.resolve(network, 'docs', 'Makefile', 'mine');
  await first.suspend(network);

  const second = open();
  current = { ...current, version: version(2) };
  await second.update(current, me);
  expect(second.status(network)[0]).toMatchObject({ state: 'connected', conflicts: [] });
  expect(existsSync(join(root, 'Makefile'))).toBe(false);
  expect(posted.mock.calls.length).toBe(submitted);
  await second.suspend(network);

  const records = JSON.parse(String(contents.get(`folders:${me}`))) as { declined?: unknown }[];
  for (const record of records) delete record.declined;
  contents.set(`folders:${me}`, Buffer.from(JSON.stringify(records)));
  const third = open();
  current = { ...current, version: version(3) };
  await third.update(current, me);
  expect(third.status(network)[0]).toMatchObject({ state: 'conflict', conflicts: ['Makefile'] });
});
