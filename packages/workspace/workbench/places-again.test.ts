import * as fs from 'node:fs';
import * as path from 'node:path';
import { writePlanFile } from '@conduit/node-support/workbench/conduit-fs';
import { writeFile } from '@conduit/workspace/file-service';
import { openResolved } from '@conduit/workspace/open-regular';
import { beforeEach, expect, it, vi } from 'vitest';
import { treeOf } from '../../../test/helpers/link-kinds';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { fsImport } from './fs-import';
import { createFile, removePermanent } from './fs-mutations';
import { inTurn } from './place-new';
import { removeCopied, stagedMove } from './staged-move';
import { createUnfinishedMoves } from './unfinished-moves';

// A folder of the project becomes a link while Conduit is at work in it.
const windows = process.platform === 'win32';
// Windows keeps no mode, so a save asks and sets none there.
const onUnix = it.skipIf(windows);
let project: string;
let away: string;
let own: string;
const at = (...parts: string[]) => path.join(project, ...parts);
/** `folder` moves aside and its name leads outside from here on. */
function swap(folder: string) {
  fs.renameSync(at(folder), at(`${folder}-before`));
  fs.symlinkSync(away, at(folder), windows ? 'junction' : null);
}
beforeEach(() => {
  [project, away, own] = ['again-project-', 'again-away-', 'again-own-'].map((name) =>
    fs.realpathSync.native(testTempDir(name)),
  );
  for (const folder of ['a', 'b']) fs.mkdirSync(at(folder));
  fs.writeFileSync(at('a', 'item'), 'mine');
  fs.writeFileSync(path.join(away, 'theirs'), 'theirs');
  vi.restoreAllMocks();
});

it('puts nothing back into a folder that became a link, and says where the item is', async () => {
  const moving = stagedMove({
    from: at('a', 'item'),
    to: at('b', 'item'),
    keepSource: false,
    replace: false,
    async inspect() {
      swap('a');
      return 'No.';
    },
  });
  await expect(moving).rejects.toThrow(`The moved item is now at ${at('b')}`);
  expect(treeOf(away)).toEqual(['/theirs=theirs']);
});

it('deletes no unfinished copy through a folder that became a link', async () => {
  let staged = '';
  const copying = stagedMove({
    from: at('a', 'item'),
    to: at('b', 'item'),
    keepSource: true,
    replace: false,
    async inspect(where) {
      staged = path.basename(where);
      swap('b');
      fs.writeFileSync(path.join(away, staged), 'theirs');
      return 'No.';
    },
  });
  await expect(copying).rejects.toThrow('An unfinished copy is left');
  expect(fs.readFileSync(path.join(away, staged), 'utf8')).toBe('theirs');
});

it('leaves an item where it waits when its old folder became a link before a start', async () => {
  const records = path.join(own, 'moves');
  const moves = createUnfinishedMoves(records);
  const staged = at('b', '.conduit-moving-00000000-0000-4000-8000-000000000000');
  fs.renameSync(at('a', 'item'), staged);
  await moves.begin().set({ from: at('a', 'item'), staged, to: at('b', 'item'), copy: false });
  swap('a');
  expect(await moves.recover()).toEqual({ restored: 0, left: 1 });
  // Also when the link leads into an open project: this version records places, so nobody follows it.
  expect(await moves.settle(() => [project, away])).toEqual([]);
  expect(treeOf(away)).toEqual(['/theirs=theirs']);
  expect(fs.readFileSync(staged, 'utf8')).toBe('mine');
  // Once its folder is back, the next start finishes it.
  fs.rmSync(at('a'));
  fs.renameSync(at('a-before'), at('a'));
  expect(await moves.recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readFileSync(at('a', 'item'), 'utf8')).toBe('mine');
});

/** Runs once around the real call of a save, which is what lets a folder change at that very step. */
function once(step: 'access' | 'chmod', then: (file: string) => void) {
  const real = fs.promises[step] as (file: string, mode: number) => Promise<void>;
  vi.spyOn(fs.promises, step).mockImplementationOnce((async (file: string, mode: number) => {
    await real(file, mode);
    then(file);
  }) as never);
}
const saves = {
  file: () => writeFile(at('a', 'item'), 'my text', [project]),
  plan: () =>
    writePlanFile(at('a'), 'one', 'my plan').then(
      () => ({ ok: true }),
      () => ({ ok: false }),
    ),
};
// Plans are in a folder of their own below the project.
const folderOf = { file: 'a', plan: 'a/.conduit/plans' };

onUnix.each(['file', 'plan'] as const)(
  'makes no temporary file for a %s where its folder was',
  async (kind) => {
    if (kind === 'plan') await saves.plan();
    once('access', () => swap(folderOf[kind]));
    const open = vi.spyOn(fs.promises, 'open');
    expect(await saves[kind]()).toMatchObject({ ok: false });
    expect(open.mock.calls.filter(([, flag]) => flag === 'wx')).toEqual([]);
  },
);

onUnix.each(['file', 'plan'] as const)(
  'writes no text of a %s into another folder',
  async (kind) => {
    if (kind === 'plan') await saves.plan();
    const open = fs.promises.open;
    const written = vi.fn();
    vi.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      if (args[1] !== 'wx') return open(...args);
      swap(folderOf[kind]);
      const handle = await open(...args);
      vi.spyOn(handle, 'writeFile').mockImplementation(written);
      return handle;
    });
    expect(await saves[kind]()).toMatchObject({ ok: false });
    expect(written).not.toHaveBeenCalled();
    expect(treeOf(away)).toEqual(['/theirs=theirs']);
  },
);

onUnix.each(['file', 'plan'] as const)(
  'replaces no file of another folder by a %s',
  async (kind) => {
    if (kind === 'plan') await saves.plan();
    const name = kind === 'file' ? 'item' : 'one.md';
    fs.writeFileSync(path.join(away, name), 'theirs');
    once('chmod', (temp) => {
      swap(folderOf[kind]);
      fs.writeFileSync(path.join(away, path.basename(temp)), 'planted');
    });
    expect(await saves[kind]()).toMatchObject({ ok: false });
    expect(fs.readFileSync(path.join(away, name), 'utf8')).toBe('theirs');
  },
);

it('deletes a folder for good from a place of its own, not by its path in the project', async () => {
  fs.mkdirSync(at('a', 'deep'));
  fs.writeFileSync(at('a', 'deep', 'theirs'), 'mine');
  fs.mkdirSync(path.join(away, 'deep'));
  fs.writeFileSync(path.join(away, 'deep', 'theirs'), 'theirs');
  const before = treeOf(away);
  const rm = fs.promises.rm;
  vi.spyOn(fs.promises, 'rm').mockImplementation(async (...args) => {
    if (fs.existsSync(at('a')) && !fs.existsSync(at('a-before'))) swap('a');
    return rm(...args);
  });
  const deleting = path.join(own, 'deleting');
  expect(await removePermanent(at('a', 'deep'), [project], deleting)).toMatchObject({ ok: true });
  expect(treeOf(away)).toEqual(before);
  expect(fs.existsSync(at('a-before', 'deep'))).toBe(false);
  expect(fs.readdirSync(deleting)).toEqual([]);
});

it('deletes for good on another drive too', async () => {
  vi.spyOn(fs.promises, 'rename').mockRejectedValue(
    Object.assign(new Error('EXDEV'), { code: 'EXDEV' }),
  );
  const deleting = path.join(own, 'deleting');
  expect(await removePermanent(at('a'), [project], deleting)).toMatchObject({ ok: true });
  expect(fs.existsSync(at('a'))).toBe(false);
});

it('saves into a new folder on a disk that stores its name in another Unicode form', async () => {
  const native = fs.realpathSync.native;
  const stored = (real: string) => (real.startsWith(at('caf')) ? real.normalize('NFD') : real);
  vi.spyOn(fs.realpathSync, 'native').mockImplementation(((of: string) =>
    stored(native(of))) as never);
  const later = vi.spyOn(fs.promises, 'realpath');
  const real = later.getMockImplementation() ?? fs.realpathSync.native;
  later.mockImplementation((async (of: string) => stored(real(of) as string)) as never);
  const local = at('café'.normalize('NFC'), 'one.txt');
  expect(await writeFile(local, 'text', [project])).toMatchObject({ ok: true });
  const other = at('cafés'.normalize('NFC'), 'one.txt');
  const remote = { expected: null, stillAllowed: async () => true };
  expect(await writeFile(other, 'text', [project], undefined, undefined, remote)).toMatchObject({
    ok: true,
  });
});

/** A record that lets a folder change just before the first step of a move. */
const movesThat = (change: () => void) => ({
  begin() {
    change();
    return { set: async () => {}, clear: async () => {} };
  },
});
const theirItem = () => path.join(away, 'item');

it.each([
  { direct: true, folder: 'b', kept: 'a' },
  { direct: false, folder: 'a', kept: 'a-before' },
])(
  'moves nothing once a folder is another one, in one step: $direct',
  async ({ direct, folder, kept }) => {
    if (folder === 'a') fs.writeFileSync(theirItem(), 'theirs');
    const before = treeOf(away);
    const moving = stagedMove({
      from: at('a', 'item'),
      to: at('b', 'item'),
      keepSource: false,
      replace: false,
      direct,
      moves: movesThat(() => swap(folder)),
    });
    await expect(moving).rejects.toThrow('A folder was changed meanwhile');
    expect(treeOf(away)).toEqual(before);
    expect(fs.readFileSync(at(kept, 'item'), 'utf8')).toBe('mine');
  },
);

it('puts no copy in place in a folder that became a link', async () => {
  const copying = stagedMove({
    from: at('a', 'item'),
    to: at('b', 'item'),
    keepSource: true,
    replace: false,
    async inspect(where) {
      swap('b');
      fs.writeFileSync(path.join(away, path.basename(where)), 'theirs');
      return null;
    },
  });
  await expect(copying).rejects.toThrow('A folder was changed meanwhile');
  expect(fs.existsSync(theirItem())).toBe(false);
});

it('puts nothing of another folder in the trash', async () => {
  fs.writeFileSync(at('b', 'item'), 'old');
  fs.writeFileSync(theirItem(), 'theirs');
  const trash = vi.fn(async () => {});
  const moving = stagedMove({
    from: at('a', 'item'),
    to: at('b', 'item'),
    keepSource: true,
    replace: true,
    trash,
    async inspect() {
      swap('b');
      return null;
    },
  });
  await expect(moving).rejects.toThrow('A folder was changed meanwhile');
  expect(trash).not.toHaveBeenCalled();
});

it('takes no item of another folder for the original it copied', async () => {
  fs.writeFileSync(theirItem(), 'theirs');
  const record = { set: async () => swap('a'), clear: async () => {} };
  const removing = removeCopied(at('a', 'item'), at('b', 'item'), async () => true, record);
  await expect(removing).rejects.toThrow('A folder was changed meanwhile');
  expect(fs.readFileSync(theirItem(), 'utf8')).toBe('theirs');
});

it.each([true, false])(
  'leaves a copied original alone in another folder, the same: %s',
  async (same) => {
    let planted: string[] = [];
    const removing = removeCopied(at('a', 'item'), at('b', 'item'), async (aside) => {
      swap('a');
      fs.writeFileSync(path.join(away, path.basename(aside)), 'theirs');
      planted = treeOf(away);
      return same;
    });
    await expect(removing).rejects.toThrow('It is now at');
    expect(treeOf(away)).toEqual(planted);
  },
);

it('makes no file in another folder', async () => {
  const mkdir = fs.promises.mkdir;
  vi.spyOn(fs.promises, 'mkdir').mockImplementationOnce((async (...args: [string]) => {
    await mkdir(...args);
    swap('b');
  }) as never);
  expect(await createFile(at('b', 'new'), [project])).toMatchObject({ ok: false });
  expect(treeOf(away)).toEqual(['/theirs=theirs']);
});

it.each(['mkdir', 'rename'] as const)(
  'deletes nothing of another folder for good, %s',
  async (step) => {
    fs.writeFileSync(theirItem(), 'theirs');
    const real = fs.promises.mkdir;
    vi.spyOn(fs.promises, step).mockImplementationOnce((async (folder: string, how: object) => {
      if (step === 'mkdir') await real(folder, how);
      swap('a');
      if (step === 'rename') throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
    }) as never);
    const deleting = removePermanent(at('a', 'item'), [project], path.join(own, 'deleting'));
    expect(await deleting).toMatchObject({ ok: false });
    expect(fs.readFileSync(theirItem(), 'utf8')).toBe('theirs');
  },
);

it('imports nothing once the folder that was asked for is another one', async () => {
  const link = (to: string) => fs.symlinkSync(at(to), at('link'), windows ? 'junction' : null);
  link('a');
  fs.writeFileSync(path.join(own, 'new'), 'text');
  const io = {
    trash: async () => {},
    async inspect() {
      fs.rmSync(at('link'));
      link('b');
      return null;
    },
  };
  const importing = fsImport([path.join(own, 'new')], at('link'), () => [project], io);
  expect(await importing).toMatchObject({ ok: false, error: 'The target folder changed.' });
  expect(treeOf(project).filter((line) => line.includes('new'))).toEqual([]);
});
