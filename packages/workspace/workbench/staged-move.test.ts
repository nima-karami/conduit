import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { readDir } from '../files/file-service';
import { fsCopy, fsMove } from './fs-dnd';
import { rename } from './fs-mutations';

/** Runs before the real call, so that another program can act at exactly that moment, or the call can fail. */
const before = vi.hoisted(() => new Map<string, (...paths: string[]) => void>());
const after = vi.hoisted(() => new Map<string, () => void>());
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const hooked =
    <A extends unknown[], R>(name: string, run: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      before.get(name)?.(...args.map(String));
      const result = await run(...args);
      after.get(name)?.();
      return result;
    };
  return {
    ...real,
    rename: hooked('rename', real.rename),
    link: hooked('link', real.link),
    unlink: hooked('unlink', real.unlink),
    rm: hooked('rm', real.rm),
  };
});
const failing = (code: string) => () => {
  throw Object.assign(new Error(code), { code });
};

let root: string;
const at = (...parts: string[]) => path.join(root, ...parts);
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const read = (file: string) => fs.readFileSync(file, 'utf8');
/** What every file below the root holds, waiting places included. */
const texts = (dir = root): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory() ? texts(path.join(dir, e.name)) : [read(path.join(dir, e.name))],
    )
    .sort();
const trash = async (item: string) => fs.rmSync(item, { recursive: true });
beforeEach(() => {
  root = fs.realpathSync.native(testTempDir('conduit-staged-'));
});
afterEach(() => {
  before.clear();
  after.clear();
});

/** Another drive: the item can only be copied to it. */
function otherDrive() {
  before.set('rename', (from, to) => {
    if (path.dirname(from) !== path.dirname(to)) failing('EXDEV')();
  });
  before.set('link', (from, to) => {
    if (path.dirname(from) !== path.dirname(to)) failing('EXDEV')();
  });
}

for (const direct of [true, false]) {
  const how = direct ? 'in one step' : 'by way of a waiting place';
  it(`lets one of two items have a name when both want it at once, ${how}`, async () => {
    for (let i = 0; i < 40; i++) {
      const [a, b, to] = [put(at('a'), 'A'), put(at('b'), 'B'), at('to')];
      const done = await Promise.all(
        [a, b].map((from) => fsMove(from, to, [root], { trash, direct })),
      );
      expect(done.map(({ ok }) => ok).sort()).toEqual([false, true]);
      expect(texts()).toEqual(['A', 'B']);
      for (const name of fs.readdirSync(root)) fs.rmSync(at(name));
    }
  });

  it(`never overwrites what another program made a moment before, ${how}`, async () => {
    const [from, to] = [put(at('a'), 'mine'), at('b')];
    before.set('link', (_from, target) => {
      if (target === to) put(to, 'theirs');
    });
    expect(await rename(from, to, [root], { direct })).toMatchObject({ ok: false });
    expect([read(from), read(to)]).toEqual(['mine', 'theirs']);
    expect(fs.readdirSync(root).sort()).toEqual(['a', 'b']);
  });

  it(`never puts a folder over one with files, ${how}`, async () => {
    put(at('a', 'file'), 'mine');
    before.set('rename', (_from, target) => {
      if (target === at('b')) put(at('b', 'other'), 'theirs');
    });
    expect(await rename(at('a'), at('b'), [root], { direct })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/already exists/),
    });
    expect(texts()).toEqual(['mine', 'theirs']);
    expect(fs.readdirSync(root).sort()).toEqual(['a', 'b']);
  });
}

it('gives each of many copies made at once a name of its own', async () => {
  const from = put(at('a.ts'), 'x');
  const folder = put(at('dir', 'f'), 'y') && at('dir');
  for (const item of [from, folder]) {
    const copies = await Promise.all(
      Array.from({ length: 12 }, () =>
        fsCopy(item, item, [root], { trash }, { onConflict: 'rename' }),
      ),
    );
    expect(copies.every(({ ok }) => ok)).toBe(true);
    expect(new Set(copies.map((c) => 'path' in c && c.path)).size).toBe(12);
  }
  expect(texts()).toHaveLength(26);
});

it('takes the next name when another program took this one', async () => {
  const from = put(at('a.ts'), 'x');
  before.set('link', (_from, to) => {
    if (to === at('a (1).ts') && !fs.existsSync(to)) put(to, 'theirs');
  });
  expect(await fsCopy(from, from, [root], { trash }, { onConflict: 'rename' })).toEqual({
    ok: true,
    path: at('a (2).ts'),
  });
  expect(read(at('a (1).ts'))).toBe('theirs');
});

it('puts nothing back over a file that was made there meanwhile, and says where the item is', async () => {
  const from = put(at('a'), 'mine');
  const inspect = async () => {
    put(from, 'new');
    return 'Refused.';
  };
  const done = await fsMove(from, at('b'), [root], { trash, inspect });
  expect(done).toMatchObject({
    ok: false,
    error: expect.stringMatching(/^Refused\. .*is now at /),
  });
  expect(read(from)).toBe('new');
  expect(
    read('error' in done ? (done.error.split(' is now at ')[1]?.slice(0, -1) ?? '') : ''),
  ).toBe('mine');
});

it('keeps a file that was saved anew under the old name during the last step', async () => {
  const from = put(at('a'), 'old');
  // An editor saves by putting another file in its place.
  after.set('link', () => fs.renameSync(put(at('temp'), 'new'), from));
  expect(await rename(from, at('b'), [root], { direct: true })).toMatchObject({
    ok: false,
    error: expect.stringMatching(/changed/),
  });
  expect([read(from), read(at('b'))]).toEqual(['new', 'old']);
});

it('moves a file where a drive has no hard links, and still overwrites nothing', async () => {
  const from = put(at('a'), 'mine');
  fs.utimesSync(from, 1000, 1000);
  before.set('link', failing('EPERM'));
  expect(await rename(from, at('b'), [root], { direct: true })).toMatchObject({ ok: true });
  expect(fs.statSync(at('b')).mtimeMs).toBe(1_000_000);
  expect(fs.readdirSync(root)).toEqual(['b']);
  before.set('link', (_from, to) => {
    put(to, 'theirs');
    failing('EPERM')();
  });
  expect(await rename(at('b'), at('c'), [root], { direct: true })).toMatchObject({ ok: false });
  expect([read(at('b')), read(at('c'))]).toEqual(['mine', 'theirs']);
});

it.skipIf(process.platform === 'win32')(
  'moves a link as the link it is, also one that leads nowhere',
  async () => {
    // A drive without hard links, where a file would be copied.
    before.set('link', failing('EPERM'));
    fs.symlinkSync('nowhere', at('a'));
    expect(await rename(at('a'), at('b'), [root], { direct: true })).toMatchObject({ ok: true });
    expect(fs.readlinkSync(at('b'))).toBe('nowhere');
    expect(fs.readdirSync(root)).toEqual(['b']);
  },
);

it('moves to another drive: copies, then deletes the original', async () => {
  otherDrive();
  put(at('src', 'sub', 'f'), 'x');
  fs.mkdirSync(at('drive'));
  for (const direct of [true, false]) {
    const [from, to] = direct ? [at('src'), at('drive', 'dst')] : [at('drive', 'dst'), at('src')];
    expect(await fsMove(from, to, [root], { trash, direct })).toEqual({ ok: true, path: to });
    expect(fs.existsSync(from)).toBe(false);
    expect(texts()).toEqual(['x']);
  }
});

it.skipIf(process.platform === 'win32')('keeps links and times on another drive', async () => {
  otherDrive();
  const file = put(at('src', 'f'), 'x');
  fs.utimesSync(file, 1000, 1000);
  fs.symlinkSync('f', at('src', 'link'));
  fs.mkdirSync(at('drive'));
  expect(await fsMove(at('src'), at('drive', 'dst'), [root], { trash })).toMatchObject({
    ok: true,
  });
  expect(fs.readlinkSync(at('drive', 'dst', 'link'))).toBe('f');
  expect(fs.statSync(at('drive', 'dst', 'f')).mtimeMs).toBe(1_000_000);
});

it.each(['edit', 'new file', 'deleted file'])(
  'keeps the original on another drive after a change to it: %s',
  async (change) => {
    otherDrive();
    const file = put(at('src', 'f'), 'old');
    put(at('src', 'g'), 'g');
    fs.mkdirSync(at('drive'));
    const inspect = async () => {
      if (change === 'edit') put(file, 'new');
      else if (change === 'new file') put(at('src', 'n'), 'new');
      else fs.rmSync(file);
      return null;
    };
    expect(await fsMove(at('src'), at('drive', 'dst'), [root], { trash, inspect })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/changed/),
    });
    const expected = { edit: ['g', 'new'], 'new file': ['g', 'new', 'old'], 'deleted file': ['g'] };
    expect(texts(at('src'))).toEqual(expected[change as keyof typeof expected]);
    expect(texts(at('drive', 'dst'))).toEqual(['g', 'old']);
    expect(fs.readdirSync(root).sort()).toEqual(['drive', 'src']);
  },
);

it('says so when the original on another drive cannot be deleted, and leaves it in its place', async () => {
  otherDrive();
  put(at('src', 'f'), 'x');
  fs.mkdirSync(at('drive'));
  before.set('rm', failing('EACCES'));
  expect(await fsMove(at('src'), at('drive', 'dst'), [root], { trash })).toMatchObject({
    ok: false,
    error: expect.stringMatching(/copied.*could not be deleted/),
  });
  expect(texts(at('src'))).toEqual(['x']);
  expect(texts(at('drive', 'dst'))).toEqual(['x']);
});

const replaceWith = (file: string, text: string) => fs.renameSync(put(at('temp'), text), file);
const isWaiting = (file: string) => path.basename(file).startsWith('.conduit-moving-');

for (const linked of [true, false]) {
  const drive = linked ? 'with hard links' : 'without hard links';
  it(`keeps what is saved while the original is being removed, on a drive ${drive}`, async () => {
    const from = put(at('a'), 'old');
    if (!linked) before.set('link', failing('EPERM'));
    before.set('unlink', () => {
      before.delete('unlink');
      replaceWith(from, 'new');
    });
    expect(await rename(from, at('b'), [root], { direct: true })).toMatchObject({ ok: true });
    expect([read(from), read(at('b'))]).toEqual(['new', 'old']);
    expect(fs.readdirSync(root).sort()).toEqual(['a', 'b']);
  });

  it(`knows another file by more than its size and time, on a drive ${drive}`, async () => {
    const from = put(at('a'), 'old');
    fs.utimesSync(from, 1000, 1000);
    if (!linked) before.set('link', failing('EPERM'));
    before.set('rename', (_from, to) => {
      if (!isWaiting(to)) return;
      before.delete('rename');
      replaceWith(from, 'new');
      fs.utimesSync(from, 1000, 1000);
    });
    expect(await rename(from, at('b'), [root], { direct: true })).toMatchObject({ ok: false });
    expect([read(from), read(at('b'))]).toEqual(['new', 'old']);
    expect(fs.readdirSync(root).sort()).toEqual(['a', 'b']);
  });
}

it('takes along what is written into the file while it gets its new name', async () => {
  const from = put(at('a'), 'old');
  after.set('link', () => fs.appendFileSync(from, ' and more'));
  expect(await rename(from, at('b'), [root], { direct: true })).toMatchObject({ ok: true });
  expect(fs.readdirSync(root)).toEqual(['b']);
  expect(read(at('b'))).toBe('old and more');
});

it('keeps a file that is written to while it is copied on a drive without hard links', async () => {
  const from = put(at('a'), 'old');
  before.set('link', failing('EPERM'));
  before.set('rename', (_from, to) => {
    if (!isWaiting(to)) return;
    before.delete('rename');
    fs.appendFileSync(from, ' and more');
  });
  expect(await rename(from, at('b'), [root], { direct: true })).toMatchObject({ ok: false });
  expect([read(from), read(at('b'))]).toEqual(['old and more', 'old']);
});

it.each(['mine', 'theirs'])(
  'leaves everything as it was when the original cannot be removed, and never deletes a file of another: %s',
  async (whose) => {
    const [from, to] = [put(at('a'), 'mine'), at('b')];
    before.set('rename', (source) => {
      if (source !== from) return;
      if (whose === 'theirs') replaceWith(to, 'theirs');
      failing('EACCES')();
    });
    expect(await rename(from, to, [root], { direct: true })).toMatchObject({ ok: false });
    expect(texts()).toEqual(whose === 'theirs' ? ['mine', 'theirs'] : ['mine']);
    expect(read(from)).toBe('mine');
  },
);

it('looks at links in a folder and never through them', async () => {
  otherDrive();
  const outside = put(at('outside', 'f'), 'old');
  put(at('src', 'g'), 'g');
  fs.symlinkSync(at('outside'), at('src', 'away'), 'junction');
  for (const name of ['one', 'two']) fs.symlinkSync(at('src'), at('src', name), 'junction');
  fs.mkdirSync(at('drive'));
  const inspect = async () => {
    put(outside, 'changed meanwhile');
    return null;
  };
  expect(await fsMove(at('src'), at('drive', 'dst'), [root], { trash, inspect })).toMatchObject({
    ok: true,
  });
  expect(fs.existsSync(at('src'))).toBe(false);
  expect(read(outside)).toBe('changed meanwhile');
}, 3000);

const listed = async (dir = root) => (await readDir(dir))?.map((e) => e.name);

it('lists nothing by its waiting name while it replaces an item', async () => {
  const [from, to] = [put(at('a'), 'new'), put(at('to', 'a'), 'old')];
  let during: unknown;
  const slow = async (item: string) => {
    expect(fs.readdirSync(at('to')).filter(isWaiting)).toHaveLength(1);
    during = await listed(at('to'));
    await trash(item);
  };
  const done = fsMove(from, to, [root], { trash: slow }, { onConflict: 'replace' });
  expect(await done).toMatchObject({ ok: true });
  expect(during).toEqual(['a']);
  expect(read(to)).toBe('new');
});

it('lists an original that could not be put back', async () => {
  const from = put(at('a'), 'mine');
  before.set('unlink', failing('EACCES'));
  before.set('rename', (path) => {
    if (isWaiting(path)) failing('EACCES')();
  });
  expect(await rename(from, at('b'), [root], { direct: true })).toMatchObject({ ok: false });
  expect((await listed())?.filter(isWaiting)).toHaveLength(1);
});

it('says where an unfinished copy is left, and lists it', async () => {
  const from = put(at('a'), 'x');
  const inspect = async () => 'Refused.';
  before.set('rm', failing('EACCES'));
  const done = await fsCopy(from, at('b'), [root], { trash, inspect });
  expect(done).toMatchObject({
    ok: false,
    error: expect.stringMatching(/^Refused\. An unfinished copy is left at .*\.conduit-moving-/),
  });
  expect((await listed())?.filter(isWaiting)).toHaveLength(1);
});

it('leaves the original under its own name when it cannot be deleted', async () => {
  const from = put(at('a'), 'mine');
  const move = () => rename(from, at('b'), [root], { direct: true });
  before.set('unlink', () => {
    before.delete('unlink');
    failing('EACCES')();
  });
  expect(await move()).toMatchObject({ ok: false, error: 'EACCES' });
  expect(fs.readdirSync(root)).toEqual(['a']);
  before.set('unlink', failing('EACCES'));
  expect(await move()).toMatchObject({ ok: false, error: `EACCES It is now at ${at('b')} too.` });
  expect(fs.readdirSync(root).sort()).toEqual(['a', 'b']);
});

it('deletes no file that took the new name at once', async () => {
  const [from, to] = [put(at('a'), 'mine'), at('b')];
  after.set('link', () => replaceWith(to, 'theirs'));
  before.set('rename', (source) => {
    if (source === from) failing('EACCES')();
  });
  expect(await rename(from, to, [root], { direct: true })).toMatchObject({ ok: false });
  expect([read(from), read(to)]).toEqual(['mine', 'theirs']);
});
