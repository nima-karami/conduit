import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { DOWNLOAD_CHUNK_BYTES, FILE_PARTS_FROM_BYTES } from '@conduit/workspace/contracts/download';
import { MAX_IMAGE_BYTES } from '@conduit/workspace/file-service';
import { STAGED_PREFIX } from '@conduit/workspace/on-its-way';
import { openRegular } from '@conduit/workspace/open-regular';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { createUnfinishedMoves } from '@conduit/workspace/workbench/unfinished-moves';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { localReach, type Reach, remoteReach, secretsOf } from '../reach';
import { createWindowFiles, type WindowFilesDeps } from './window-files';

let base: string;
let root: string;
let outside: string;
const put = (p: string, text = 'x') => {
  writeFileSync(p, text);
  return p;
};
const b64 = (text: string) => Buffer.from(text).toString('base64');
beforeEach(() => {
  base = realpathSync.native(testTempDir('conduit-window-files-'));
  root = path.join(base, 'root');
  outside = path.join(base, 'outside');
  mkdirSync(root);
  mkdirSync(outside);
});

const ignoring = (...names: string[]): WindowFilesDeps['ignored'] => ({
  names: async () => new Set(names),
  below: async () => new Set(names),
});

function open(over: Partial<WindowFilesDeps> = {}) {
  const sent: HostToWebview[] = [];
  const watched = { set: vi.fn(), close: vi.fn() };
  let changed = (_path: string) => {};
  const trash = vi.fn(async () => {});
  const roots = over.roots ?? (() => [root]);
  const made = createWindowFiles({
    roots,
    emit: (m) => sent.push(m),
    trash,
    moves: createUnfinishedMoves(path.join(base, 'unfinished-moves')),
    deleting: path.join(base, 'deleting'),
    ignored: ignoring(),
    watch: (cb) => {
      changed = cb;
      return watched;
    },
    ...over,
  });
  const as = (reach: Reach, reads?: Reach) => ({
    post: (message: WebviewToHost) => made.post(message, reach),
    calls: made.calls(reach, reads),
    close: made.close,
  });
  return {
    files: as(localReach(roots)),
    as,
    sent,
    watched,
    trash,
    change: (p: string) => changed(p),
  };
}

describe('reading', () => {
  it('says that a folder could not be read, rather than that it is empty', async () => {
    const { files, sent } = open();
    const gone = path.join(root, 'gone');
    await files.post({ type: 'readDir', path: gone });
    await files.post({ type: 'readDir', path: root });
    expect(sent).toEqual([
      { type: 'dirEntries', path: gone, entries: [], unread: true },
      { type: 'dirEntries', path: root, entries: [] },
    ]);
  });

  it('lists a folder and marks what git ignores', async () => {
    put(path.join(root, 'a.log'));
    put(path.join(root, 'b.ts'));
    const { files, sent } = open({ ignored: ignoring('a.log') });
    await files.post({ type: 'readDir', path: root });
    expect(sent).toEqual([
      {
        type: 'dirEntries',
        path: root,
        entries: [
          { name: 'a.log', kind: 'file', ignored: true },
          { name: 'b.ts', kind: 'file' },
        ],
      },
    ]);
  });

  it('never shows an older list of a folder after a newer one', async () => {
    put(path.join(root, 'a.ts'));
    const late = Promise.withResolvers<Set<string>>();
    const ignored = vi.fn(async () => new Set<string>()).mockReturnValueOnce(late.promise);
    const { files, sent } = open({ ignored: { names: ignored, below: ignored } });
    const older = files.post({ type: 'readDir', path: root });
    await vi.waitFor(() => expect(ignored).toHaveBeenCalledOnce());
    mkdirSync(path.join(root, 'made'));
    await files.post({ type: 'readDir', path: root });
    late.resolve(new Set());
    await older;
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent)).toContain('made');
  });

  it('reads a file', async () => {
    const { files, sent } = open();
    await files.post({ type: 'readFile', path: put(path.join(root, 'a.txt'), 'hi') });
    expect(sent).toMatchObject([{ type: 'fileContent', doc: { content: 'hi' } }]);
  });

  it('never shows an older content of a file after a newer one, and says which read it answers', async () => {
    const file = put(path.join(root, 'a.txt'), 'old');
    const { as, sent } = open();
    const reach = localReach(() => [root]);
    const held = Promise.withResolvers<void>();
    const opening = vi.fn(reach.open).mockImplementationOnce(async (...args) => {
      const handle = await reach.open(...args);
      await held.promise;
      return handle;
    });
    const files = as({ ...reach, open: opening });
    const older = files.post({ type: 'readFile', path: file, asked: 1 });
    await vi.waitFor(() => expect(opening).toHaveBeenCalledOnce());
    put(file, 'new');
    await files.post({ type: 'readFile', path: file, asked: 2 });
    held.resolve();
    await older;
    expect(sent).toMatchObject([{ type: 'fileContent', doc: { content: 'new' }, asked: 2 }]);
  });

  it('gives a document an image from inside the roots only', async () => {
    const png = path.join(root, 'a.png');
    const { files, sent } = open();
    await files.post({ type: 'md:image', requestId: 1, path: put(png) });
    await files.post({ type: 'md:image', requestId: 2, path: put(path.join(outside, 'b.png')) });
    await files.post({ type: 'md:image', requestId: 3, path: put(path.join(root, 'c.txt')) });
    expect(sent).toEqual([
      { type: 'md:imageResult', requestId: 1, dataUrl: `data:image/png;base64,${b64('x')}` },
      { type: 'md:imageResult', requestId: 2, error: 'Image not found' },
      { type: 'md:imageResult', requestId: 3, error: 'Not an image' },
    ]);
  });

  it('watches the files the window has open, and stops with it', async () => {
    const { files, sent, watched, change } = open();
    await files.post({ type: 'watchFiles', paths: ['/a'] });
    expect(watched.set).toHaveBeenCalledWith(['/a']);
    change('/a');
    expect(sent).toEqual([{ type: 'fileChanged', path: '/a' }]);
    await files.close();
    expect(watched.close).toHaveBeenCalled();
  });

  it('leaves other messages alone', () => {
    expect(open().files.post({ type: 'ready' })).toBeNull();
  });
});

describe('a change the watch could not see', () => {
  const told = (sent: HostToWebview[]) =>
    sent.flatMap((m) => (m.type === 'fileChanged' ? [m.path] : []));
  const here = () => localReach(() => [root]);
  const elsewhere = () =>
    remoteReach({ roots: () => [root], files: 'filtered', isSecret: () => false });

  for (const [from, reach] of [
    ['this computer', here],
    ['another device', elsewhere],
  ] as const) {
    it(`is reported when a file read for ${from} is watched again`, async () => {
      const file = path.join(root, 'a.txt');
      const kept = path.join(root, 'b.txt');
      put(file, 'old');
      put(kept, 'same');
      const { as, sent } = open();
      const client = as(reach());
      for (const p of [file, kept]) await client.post({ type: 'readFile', path: p });
      await client.post({ type: 'watchFiles', paths: [file, kept] });
      await client.post({ type: 'watchFiles', paths: [] });
      put(file, 'changed while nobody showed it');
      expect(told(sent)).toEqual([]);

      await client.post({ type: 'watchFiles', paths: [file, kept] });

      expect(told(sent)).toEqual([file]);
    });

    it(`is reported when it lands between the read and the watch for ${from}`, async () => {
      const file = path.join(root, 'a.txt');
      put(file, 'old');
      const { as, sent } = open();
      const client = as(reach());
      await client.post({ type: 'readFile', path: file });
      rmSync(file);

      await client.post({ type: 'watchFiles', paths: [file] });

      expect(told(sent)).toEqual([file]);
    });
  }

  it('is not asked about a file that was never read, or by a check on the side', async () => {
    const file = path.join(root, 'a.txt');
    put(file, 'old');
    const { files, sent } = open();
    await files.post({ type: 'watchFiles', paths: [file] });
    await files.post({ type: 'watchFiles', paths: [] });
    await files.post({ type: 'readFile', path: file, requestId: 1 });
    put(file, 'new text');

    await files.post({ type: 'watchFiles', paths: [file] });

    expect(told(sent)).toEqual([]);
  });
});

describe('writing', () => {
  it('saves inside the roots, and outside them only a file this window was given', async () => {
    const { files } = open();
    const other = open().files;
    const file = put(path.join(outside, 'a.txt'));
    const write = (f = files) => f.calls.writeFile(file, 'new');
    expect((await write()).ok).toBe(false);
    await files.post({ type: 'readFile', path: file });
    expect((await write(other)).ok).toBe(false);
    expect((await write()).ok).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect((await files.calls.writeFile(path.join(root, 'b.txt'), 'b')).ok).toBe(true);
  });

  it('gives no leave to write a file it failed to read', async () => {
    const { files } = open();
    const file = path.join(outside, 'later.txt');
    await files.post({ type: 'readFile', path: file });
    expect((await files.calls.writeFile(file, 'x')).ok).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it('does not save over a file that changed since it was read', async () => {
    const file = put(path.join(root, 'a.txt'), 'theirs');
    const { files } = open();
    expect(await files.calls.writeFile(file, 'mine', { expected: 'before' })).toMatchObject({
      ok: false,
    });
    expect(readFileSync(file, 'utf8')).toBe('theirs');
  });

  it('refuses options it does not understand', async () => {
    const file = put(path.join(root, 'a.txt'), 'theirs');
    const options = { expected: 5 } as unknown as { expected: string };
    expect((await open().files.calls.writeFile(file, 'x', options)).ok).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('theirs');
  });

  it('deletes to the trash, and says so when it cannot', async () => {
    const file = put(path.join(root, 'a.txt'));
    const { files, trash } = open();
    expect((await files.calls.fsMutate({ op: 'remove', path: file })).ok).toBe(true);
    expect(trash).toHaveBeenCalledWith(file);
    const broken = open({ trash: async () => Promise.reject(new Error('no trash here')) }).files;
    expect(await broken.calls.fsMutate({ op: 'remove', path: file })).toEqual({
      ok: false,
      error: 'no trash here',
    });
    expect(existsSync(file)).toBe(true);
  });

  it('never trashes outside the roots, or a root itself', async () => {
    const { files, trash } = open();
    for (const p of [put(path.join(outside, 'a')), root])
      expect((await files.calls.fsMutate({ op: 'remove', path: p })).ok).toBe(false);
    expect(trash).not.toHaveBeenCalled();
  });

  it('creates, renames, moves and copies inside the roots only', async () => {
    const { calls } = open().files;
    const [a, b, dir, out] = ['a', 'b', 'dir', '../outside/x'].map((n) => path.join(root, n));
    expect((await calls.fsMutate({ op: 'createFile', path: a })).ok).toBe(true);
    expect((await calls.fsMutate({ op: 'createDir', path: dir })).ok).toBe(true);
    expect((await calls.fsMutate({ op: 'rename', from: a, to: b })).ok).toBe(true);
    expect((await calls.fsCopy(b, path.join(dir, 'c'))).ok).toBe(true);
    expect((await calls.fsMove(b, path.join(dir, 'b'))).ok).toBe(true);
    for (const refused of [
      calls.fsMutate({ op: 'createFile', path: out }),
      calls.fsMutate({ op: 'rename', from: path.join(dir, 'b'), to: out }),
      calls.fsCopy(path.join(dir, 'b'), out),
      calls.fsMove(path.join(dir, 'b'), out),
    ])
      expect((await refused).ok).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(['b', 'c']);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('asks for the roots every time', async () => {
    let roots = [root];
    const { calls } = open({ roots: () => roots }).files;
    roots = [];
    expect((await calls.fsMutate({ op: 'createFile', path: path.join(root, 'a') })).ok).toBe(false);
  });
});

describe('uploading', () => {
  const part = (text: string, last: boolean, over = {}) => ({
    id: 'u1',
    folder: root,
    name: 'a.txt',
    base64: b64(text),
    last,
    onConflict: 'refuse' as const,
    ...over,
  });

  it('shows the file only when its last part is there', async () => {
    const { calls } = open().files;
    expect((await calls.upload(part('one ', false))).ok).toBe(true);
    expect(existsSync(path.join(root, 'a.txt'))).toBe(false);
    expect(await calls.upload(part('two', true))).toEqual({
      ok: true,
      path: path.join(root, 'a.txt'),
    });
    expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('one two');
    expect(readdirSync(root)).toEqual(['a.txt']);
  });

  it('keeps parts sent at once in order, and two uploads apart', async () => {
    const { calls } = open().files;
    await Promise.all([
      ...['1', '2', '3', '4'].map((t, i) => calls.upload(part(t, i === 3))),
      ...['a', 'b'].map((t, i) => calls.upload(part(t, i === 1, { id: 'u2', name: 'b.txt' }))),
    ]);
    expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('1234');
    expect(readFileSync(path.join(root, 'b.txt'), 'utf8')).toBe('ab');
  });

  it('does what was asked about a name that is taken', async () => {
    const { calls } = open({ trash: async (item) => rmSync(item) }).files;
    const taken = put(path.join(root, 'a.txt'), 'old');
    expect((await calls.upload(part('new', true))).ok).toBe(false);
    expect(readFileSync(taken, 'utf8')).toBe('old');
    expect(await calls.upload(part('new', true, { onConflict: 'rename' }))).toEqual({
      ok: true,
      path: path.join(root, 'a (1).txt'),
    });
    expect((await calls.upload(part('new', true, { onConflict: 'overwrite' }))).ok).toBe(true);
    expect(readFileSync(taken, 'utf8')).toBe('new');
    expect(readdirSync(root).sort()).toEqual(['a (1).txt', 'a.txt']);
  });

  it('refuses a folder outside the roots and a name that is a path', async () => {
    const { calls } = open().files;
    for (const over of [
      { folder: outside },
      { folder: path.join(root, '..', 'outside') },
      ...['', '.', '..', '../x', 'a/b', 'a\0b'].map((name) => ({ name })),
    ])
      expect((await calls.upload(part('x', true, over))).ok, JSON.stringify(over)).toBe(false);
    expect(readdirSync(outside)).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a link that leads out of the roots, and one from outside that leads in',
    async () => {
      const { calls } = open().files;
      const [out, into] = [path.join(root, 'out'), path.join(outside, 'into')];
      symlinkSync(outside, out);
      symlinkSync(root, into);
      for (const folder of [out, into])
        expect((await calls.upload(part('x', true, { folder }))).ok, folder).toBe(false);
      expect(readdirSync(outside)).toEqual(['into']);
      expect(readdirSync(root)).toEqual(['out']);
    },
  );

  it('refuses a part for another place than the upload began with', async () => {
    const { calls } = open().files;
    await calls.upload(part('a', false));
    expect((await calls.upload(part('b', true, { name: 'other.txt' }))).ok).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });

  it('leaves nothing behind when the window closes halfway', async () => {
    const { files } = open();
    await files.calls.upload(part('a', false));
    await files.close();
    expect(readdirSync(root)).toEqual([]);
    expect((await files.calls.upload(part('b', true))).ok).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });
});

it('watches only the files this client may open', async () => {
  const { as, watched } = open();
  const mine = path.join(root, 'a.ts');
  const reach: Reach = {
    opens: async (p) => p === mine,
    opensAll: async (paths) => paths.filter((p) => p === mine),
    takes: async () => 'yes' as const,
    lists: () => true,
    reads: (folder, read) => read(folder),
    embeds: async () => true,
    open: openRegular,
    erases: false,
    here: false,
  };
  await as(reach).post({ type: 'watchFiles', paths: [mine, path.join(root, '.env')] });
  expect(watched.set).toHaveBeenCalledExactlyOnceWith([mine]);
});

it('watches what was asked last, however long the check of an earlier list takes', async () => {
  const { as, watched } = open();
  const held: (() => void)[] = [];
  const reach: Reach = {
    ...localReach(() => [root]),
    opensAll: (paths) =>
      new Promise((resolve) => {
        if (paths[0] === '/slow') held.push(() => resolve(paths));
        else resolve(paths);
      }),
  };
  const files = as(reach);
  const slow = files.post({ type: 'watchFiles', paths: ['/slow'] });
  await files.post({ type: 'watchFiles', paths: ['/last'] });
  held[0]();
  await slow;
  expect(watched.set.mock.calls).toEqual([[['/last']]]);
  const late = files.post({ type: 'watchFiles', paths: ['/slow'] });
  await files.close();
  held[1]();
  await late;
  expect(watched.set).toHaveBeenCalledTimes(1);
});

describe('what a folder holds', () => {
  const guarded = (roots = () => [root]) =>
    remoteReach({ roots, files: 'filtered', isSecret: secretsOf(path.join(base, 'profile')) });

  it('refuses a folder too large to look through, and never asks this computer', async () => {
    const big = path.join(root, 'big');
    mkdirSync(big);
    for (let i = 0; i < 30; i++) put(path.join(big, `${i}.ts`));
    const { as, files } = open({ lookThrough: 20 });
    const move = [big, path.join(root, 'moved')] as const;
    expect(await as(guarded()).calls.fsMove(...move)).toEqual({
      ok: false,
      error: expect.stringMatching(/too large/),
    });
    expect(await files.calls.fsMove(...move)).toMatchObject({ ok: true });
  });

  it("lets the machine's owner move a folder with a secret in it", async () => {
    const from = path.join(root, 'app');
    mkdirSync(from);
    put(path.join(from, '.env'));
    const { files } = open();
    expect(await files.calls.fsMove(from, path.join(root, 'app2'))).toMatchObject({ ok: true });
  });
});

it.skipIf(process.platform === 'win32')('never waits for a file that is a pipe', async () => {
  const pipe = path.join(root, 'pipe');
  // Six different files: of two reads of one file under way together, the older answer may not be sent.
  const names = ['', '.png', '.pdf', '-2', '-2.png', '-2.pdf'].map((end) => pipe + end);
  for (const name of names) execFileSync('mkfifo', [name]);
  const { files, sent } = open();
  await Promise.all(names.map((name) => files.post({ type: 'readFile', path: name })));
  await files.post({ type: 'readFile', path: put(path.join(root, 'a.ts'), 'text') });
  expect(sent).toHaveLength(7);
  expect(sent.slice(0, 6)).toMatchObject(
    names.map(() => ({ doc: { content: '', error: expect.any(String) } })),
  );
  expect(sent[6]).toMatchObject({ doc: { content: 'text' } });
  expect(await files.calls.writeFile(pipe, 'x', { expected: '' })).toMatchObject({ ok: false });
});

it('leaves a folder where it was when a secret appears in it while it is looked through', async () => {
  const from = path.join(root, 'app');
  mkdirSync(from);
  put(path.join(from, 'a.ts'));
  const isSecret = secretsOf(path.join(base, 'profile'));
  const real = remoteReach({ roots: () => [root], files: 'filtered', isSecret });
  const { as } = open();
  let late = '';
  const reach: Reach = {
    ...real,
    takes: async (...args) => {
      const answer = await real.takes(...args);
      if (late) put(late);
      late = '';
      return answer;
    },
  };
  const { calls } = as(reach);
  const to = path.join(root, 'app2');
  const ways = [
    () => calls.fsMove(from, to),
    () => calls.fsCopy(from, to),
    () => calls.fsMutate({ op: 'rename', from, to }),
  ];
  for (const go of ways) {
    late = path.join(from, '.env');
    expect(await go()).toMatchObject({ ok: false, error: expect.stringMatching(/access/) });
    expect(readdirSync(root)).toEqual(['app']);
    rmSync(path.join(from, '.env'));
  }
  expect(await calls.fsMove(from, to)).toMatchObject({ ok: true });
  expect(readdirSync(root)).toEqual(['app2']);
});

it('deletes for good only for the owner, here or from their own device', async () => {
  const isSecret = secretsOf(path.join(base, 'profile'));
  const from = (files: 'owner' | 'filtered') =>
    remoteReach({ roots: () => [root], files, isSecret });
  const file = put(path.join(root, 'a.ts'));
  const { as, files, trash } = open();
  const erase = { op: 'removePermanent', path: file } as const;
  expect(await as(from('filtered')).calls.fsMutate(erase)).toEqual({
    ok: false,
    error: expect.stringMatching(/owner/),
  });
  expect(existsSync(file)).toBe(true);
  expect(await as(from('filtered')).calls.fsMutate({ op: 'remove', path: file })).toMatchObject({
    ok: true,
  });
  expect(trash).toHaveBeenCalledOnce();
  expect(await as(from('owner')).calls.fsMutate(erase)).toMatchObject({ ok: true });
  put(file);
  expect(await files.calls.fsMutate(erase)).toMatchObject({ ok: true });
  expect(existsSync(file)).toBe(false);
});

it('lists nothing of a folder that was changed for a link after it was checked', async () => {
  const { as, sent } = open();
  const isSecret = secretsOf(path.join(base, 'profile'));
  const real = remoteReach({ roots: () => [root], files: 'filtered', isSecret });
  put(path.join(outside, 'theirs'), 'private');
  const folder = path.join(root, 'folder');
  mkdirSync(folder);
  const swap = () => {
    rmSync(folder, { recursive: true });
    symlinkSync(outside, folder, 'junction');
  };
  const swapped: Reach = {
    ...real,
    opens: async (p) => {
      const yes = await real.opens(p);
      swap();
      return yes;
    },
    reads: (p, read) =>
      real.reads(p, (found) => {
        swap();
        return read(found);
      }),
  };
  await as(swapped).post({ type: 'readDir', path: folder });
  expect(sent).toHaveLength(1);
  expect(JSON.stringify(sent)).not.toContain('theirs');
});

it('reads nothing that took the place of a file after it was checked', async () => {
  const { as, sent } = open();
  const isSecret = secretsOf(path.join(base, 'profile'));
  const real = remoteReach({ roots: () => [root], files: 'filtered', isSecret });
  put(path.join(outside, 'theirs'), 'withheld');
  const swap = (file: string) => {
    rmSync(file, { force: true });
    symlinkSync(path.join(outside, 'theirs'), file);
  };
  // The first check says yes, and then the file is changed for a link.
  const swapped: Reach = {
    ...real,
    opens: async (p) => {
      const yes = await real.opens(p);
      swap(p);
      return yes;
    },
    embeds: async (p) => {
      const yes = await real.embeds(p);
      swap(p);
      return yes;
    },
  };
  for (const name of ['a.ts', 'b.pdf']) {
    await as(swapped).post({ type: 'readFile', path: put(path.join(root, name)) });
    expect(sent.at(-1)).toMatchObject({ doc: { content: '', error: expect.any(String) } });
  }
  const picture = put(path.join(root, 'c.png'));
  await as(swapped).post({ type: 'md:image', requestId: 1, path: picture });
  expect(sent.at(-1)).toMatchObject({ type: 'md:imageResult', error: expect.any(String) });
  expect(JSON.stringify(sent)).not.toMatch(/withheld|d2l0aGhl/);
});

it('watches at most 2,000 files for another device, and keeps the last list when it refuses one', async () => {
  const { as, files, watched } = open();
  const isSecret = secretsOf(path.join(base, 'profile'));
  const phone = as(remoteReach({ roots: () => [root], files: 'owner', isSecret }));
  const many = (n: number) => Array.from({ length: n }, (_, i) => path.join(root, `${i}.ts`));
  await phone.post({ type: 'watchFiles', paths: many(2000) });
  expect(watched.set).toHaveBeenLastCalledWith(many(2000));
  await expect(phone.post({ type: 'watchFiles', paths: many(2001) })).rejects.toThrow(/many/);
  expect(watched.set).toHaveBeenCalledOnce();
  await files.post({ type: 'watchFiles', paths: many(2001) });
  expect(watched.set).toHaveBeenLastCalledWith(many(2001));
});

describe('an upload over a file', () => {
  const over = (text: string, more = {}) => ({
    id: 'u',
    folder: root,
    name: 'a.txt',
    base64: Buffer.from(text).toString('base64'),
    last: true,
    onConflict: 'overwrite' as const,
    ...more,
  });

  it('puts the old one in the trash, and only once the new one is complete', async () => {
    const old = put(path.join(root, 'a.txt'), 'old');
    const kept: string[] = [];
    const trash = vi.fn(async (item: string) => {
      kept.push(readFileSync(item, 'utf8'));
      rmSync(item);
    });
    const { calls } = open({ trash }).files;
    await calls.upload(over('new ', { last: false }));
    expect(trash).not.toHaveBeenCalled();
    expect((await calls.upload(over('text'))).ok).toBe(true);
    expect(kept).toEqual(['old']);
    expect(readFileSync(old, 'utf8')).toBe('new text');
    expect((await calls.upload(over('x', { name: 'free.txt' }))).ok).toBe(true);
    expect(trash).toHaveBeenCalledOnce();
  });

  it('leaves it alone when the trash refuses it, and never replaces a folder', async () => {
    const old = put(path.join(root, 'a.txt'), 'old');
    mkdirSync(path.join(root, 'folder'));
    const trash = vi.fn(async () => {
      throw new Error('The trash is full.');
    });
    const { calls } = open({ trash }).files;
    expect(await calls.upload(over('new'))).toEqual({ ok: false, error: 'The trash is full.' });
    expect((await calls.upload(over('new', { name: 'folder' }))).ok).toBe(false);
    expect(trash).toHaveBeenCalledOnce();
    expect(readFileSync(old, 'utf8')).toBe('old');
    expect(readdirSync(root).sort()).toEqual(['a.txt', 'folder']);
  });

  it('lets two at once replace it one after the other', async () => {
    const old = put(path.join(root, 'a.txt'), 'old');
    const kept: string[] = [];
    const trash = async (item: string) => {
      kept.push(readFileSync(item, 'utf8'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      rmSync(item);
    };
    const { calls } = open({ trash }).files;
    const both = ['1', '2'].map((id) => calls.upload(over(id, { id })));
    expect((await Promise.all(both)).map(({ ok }) => ok)).toEqual([true, true]);
    expect([...kept, readFileSync(old, 'utf8')].sort()).toEqual(['1', '2', 'old']);
  });

  it('says where the old one is when a file took its name meanwhile', async () => {
    const old = put(path.join(root, 'a.txt'), 'old');
    const trash = async (item: string) => writeFileSync(item, 'theirs');
    expect(await open({ trash }).files.calls.upload(over('new'))).toEqual({
      ok: false,
      error: expect.stringMatching(/already exists.*in the trash/),
    });
    expect(readFileSync(old, 'utf8')).toBe('theirs');
  });
});

it('shows its owner an item that a power cut left on its way to a new name', async () => {
  const left = `${STAGED_PREFIX}1`;
  put(path.join(root, left));
  const { files, as, sent } = open();
  const isSecret = secretsOf(path.join(base, 'profile'));
  const phone = as(remoteReach({ roots: () => [root], files: 'owner', isSecret }));
  for (const client of [files, phone]) await client.post({ type: 'readDir', path: root });
  for (const message of sent) expect(message).toMatchObject({ entries: [{ name: left }] });
  expect(sent).toHaveLength(2);
});

it('renames and moves in one step here, and by way of a waiting place for another device', async () => {
  const { as } = open();
  const steps = async (here: boolean) => {
    const takes = vi.fn(async (_path: string, _limit: number, _staged?: string) => 'yes' as const);
    const { calls } = as({ ...localReach(() => [root]), here, takes });
    const [a, b, c] = ['a.ts', 'b.ts', 'c.ts'].map((name) => path.join(root, name));
    put(a);
    expect(await calls.fsMutate({ op: 'rename', from: a, to: b })).toMatchObject({ ok: true });
    expect(await calls.fsMove(b, c)).toMatchObject({ ok: true });
    rmSync(c);
    return takes.mock.calls.filter(([, , staged]) => staged !== undefined).length;
  };
  expect(await steps(true)).toBe(0);
  expect(await steps(false)).toBe(2);
});

it('bounds each remote watch list without dropping another window’s watches', async () => {
  const first = open();
  const second = open();
  const reach = { ...localReach(() => [root]), here: false };
  const paths = Array.from({ length: 2000 }, (_, i) => path.join(root, `file-${i}`));
  try {
    await first.as(reach).post({ type: 'watchFiles', paths });
    await second.as(reach).post({ type: 'watchFiles', paths });
    await expect(
      first.as(reach).post({ type: 'watchFiles', paths: [...paths, root] }),
    ).rejects.toMatchObject({ kind: 'refused' });
    expect(first.watched.set).toHaveBeenCalledExactlyOnceWith(paths);
    expect(second.watched.set).toHaveBeenCalledExactlyOnceWith(paths);
  } finally {
    await first.files.close();
    await second.files.close();
  }
});

it('limits one remote window without using another window’s upload slots, and cleans up on close', async () => {
  const reach = remoteReach({
    roots: () => [root],
    files: 'filtered',
    isSecret: secretsOf(path.join(base, 'profile')),
  });
  const a = open().as(reach);
  const b = open().as(reach);
  const part = (id: string, last = false) => ({
    id,
    folder: root,
    name: `${id}.txt`,
    last,
    base64: 'YQ==',
    onConflict: 'refuse' as const,
  });
  try {
    const started = await Promise.all(
      Array.from({ length: 8 }, (_, i) => a.calls.upload(part(`a${i}`))),
    );
    expect(started.every((result) => result.ok)).toBe(true);
    expect(await a.calls.upload(part('wait'))).toMatchObject({ ok: false, code: 'busy' });
    expect(await b.calls.upload(part('b0', true))).toMatchObject({ ok: true });
    await a.close();
    expect(readdirSync(root)).toEqual(['b0.txt']);
  } finally {
    await a.close();
    await b.close();
  }
});

describe('reading a saved file in download chunks', () => {
  const partBytes = 180 * 1024;
  it('reads a bounded chunk of a regular saved file, including non-ASCII names', async () => {
    const { files } = open();
    const name = path.join(root, 'Résumé 日本語.txt');
    const bytes = Buffer.concat([Buffer.alloc(partBytes, 71), Buffer.from('end')]);
    writeFileSync(name, bytes);
    const first = await files.calls.readFileChunk({ path: name, offset: 0 });
    expect(first).toMatchObject({ ok: true, size: bytes.length, version: expect.any(String) });
    if (!first.ok) throw Error(first.error);
    expect(Buffer.from(first.base64, 'base64')).toEqual(bytes.subarray(0, partBytes));
    const second = await files.calls.readFileChunk({
      path: name,
      offset: partBytes,
      version: first.version,
    });
    expect(second).toEqual({
      ok: true,
      size: bytes.length,
      version: first.version,
      base64: b64('end'),
    });
    expect(
      await files.calls.readFileChunk({
        path: name,
        offset: bytes.length + 1,
        version: first.version,
      }),
    ).toMatchObject({ ok: false });
    expect(await files.calls.readFileChunk({ path: root, offset: 0 })).toMatchObject({ ok: false });
  });

  it('refuses later chunks after the file changes or its allowed root is removed', async () => {
    let roots = [root];
    const { as } = open({ roots: () => roots });
    const guest = as(
      remoteReach({
        roots: () => roots,
        files: 'filtered',
        isSecret: secretsOf(path.join(base, 'profile')),
      }),
    );
    const name = path.join(root, 'still-open.txt');
    writeFileSync(name, Buffer.alloc(partBytes + 4, 1));
    const first = await guest.calls.readFileChunk({ path: name, offset: 0 });
    if (!first.ok) throw Error(first.error);
    const replacement = path.join(root, 'replacement.txt');
    writeFileSync(replacement, Buffer.alloc(partBytes + 4, 2));
    renameSync(replacement, name);
    expect(
      await guest.calls.readFileChunk({ path: name, offset: partBytes, version: first.version }),
    ).toMatchObject({ ok: false, code: 'changed' });
    roots = [];
    expect(await guest.calls.readFileChunk({ path: name, offset: 0 })).toMatchObject({
      ok: false,
      code: 'access',
    });
  });
});

describe('opening a large image or PDF in parts', () => {
  const large = Buffer.alloc(FILE_PARTS_FROM_BYTES, 5);
  const opened = async (name: string, bytes: Buffer, parts?: true) => {
    const { files, sent } = open();
    const file = path.join(root, name);
    writeFileSync(file, bytes);
    await files.post({ type: 'readFile', path: file, ...(parts && { parts }) });
    return { files, file, answers: sent.filter((m) => m.type === 'fileContent') };
  };

  it.each(['a.png', 'a.pdf'])('answers with the start of %s', async (name) => {
    const { files, file, answers } = await opened(name, large, true);
    expect(answers).toHaveLength(1);
    const { doc, first } = answers[0];
    expect(doc).toMatchObject({ path: file, content: '', binary: true });
    expect(doc).not.toHaveProperty('image');
    expect(doc).not.toHaveProperty('pdf');
    expect(first).toMatchObject({ size: large.length });
    expect(
      await files.calls.readFileChunk({
        path: file,
        offset: DOWNLOAD_CHUNK_BYTES,
        version: first?.version,
      }),
    ).toMatchObject({ ok: true, version: first?.version });
  });

  it.each<[string, string, Buffer, true | undefined]>([
    ['who did not ask for parts', 'a.png', large, undefined],
    ['a smaller image', 'a.png', large.subarray(1), true],
    ['any other file', 'a.bin', large, true],
    ['an image over the limit', 'a.png', Buffer.alloc(MAX_IMAGE_BYTES + 1), true],
  ])('answers whole for %s', async (_, name, bytes, parts) => {
    const { answers } = await opened(name, bytes, parts);
    expect(answers).toHaveLength(1);
    expect(answers[0]).not.toHaveProperty('first');
  });

  it('gives who may only look the parts of what opening shows, and no download', async () => {
    const isSecret = secretsOf(path.join(base, 'profile'));
    const may = (roots: string[]) =>
      remoteReach({ roots: () => roots, files: 'filtered', isSecret });
    const { calls } = open().as(may([]), may([root]));
    const chunk = async (name: string, size = 6 * 1024 * 1024) => {
      const file = path.join(root, name);
      writeFileSync(file, '');
      truncateSync(file, size);
      const first = await calls.readFileChunk({ path: file, offset: 0 });
      if (!first.ok) return first.code;
      const next = { path: file, offset: DOWNLOAD_CHUNK_BYTES, version: first.version };
      return (await calls.readFileChunk(next)).ok;
    };
    expect(await chunk('a.png')).toBe(true);
    expect(await chunk('a.pdf', MAX_IMAGE_BYTES + 1)).toBe(true);
    expect(await chunk('a.bin')).toBe('access');
    expect(await chunk('large.png', MAX_IMAGE_BYTES + 1)).toBe('access');
    mkdirSync(path.join(root, '.ssh'));
    expect(await chunk('.ssh/id.png')).toBe('access');
    const elsewhere = path.join(outside, 'b.png');
    writeFileSync(elsewhere, 'x');
    expect(await calls.readFileChunk({ path: elsewhere, offset: 0 })).toMatchObject({
      ok: false,
      code: 'access',
    });
  });
});
