import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { stagedMove } from './staged-move';
import { createUnfinishedMoves } from './unfinished-moves';

/** Runs around the real call. One that never settles is a power cut at that moment. */
const before = vi.hoisted(() => new Map<string, (...paths: string[]) => Promise<void> | void>());
const after = vi.hoisted(() => new Map<string, (...paths: string[]) => Promise<void> | void>());
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const hooked =
    <A extends unknown[], R>(name: string, run: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      await before.get(name)?.(...args.map(String));
      const result = await run(...args);
      await after.get(name)?.(...args.map(String));
      return result;
    };
  return {
    ...real,
    rename: hooked('rename', real.rename),
    link: hooked('link', real.link),
    unlink: hooked('unlink', real.unlink),
    rm: hooked('rm', real.rm),
    readFile: hooked('readFile', real.readFile),
  };
});

let root: string;
let records: string;
const at = (...parts: string[]) => path.join(root, ...parts);
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
beforeEach(() => {
  root = fs.realpathSync.native(testTempDir('conduit-unfinished-'));
  records = path.join(testTempDir('conduit-records-'), 'moves');
});
afterEach(() => {
  before.clear();
  after.clear();
});
const left = () => (fs.existsSync(records) ? fs.readdirSync(records) : []);
/** The next read of a record fails, and those after it don't. */
const failOneRead = (code: string) =>
  before.set('readFile', (file) => {
    if (path.dirname(file) !== records) return;
    before.delete('readFile');
    throw Object.assign(new Error(code), { code });
  });
const trash = async (item: string) => fs.rmSync(item, { recursive: true });
const otherDrive = (from: string, to: string) => {
  if (path.dirname(from) !== path.dirname(to) && from.startsWith(root))
    throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
};

type Job = Parameters<typeof stagedMove>[0];
/** Starts a move and settles once it has come to `cut`, where it stays. */
async function cutOff(
  job: Partial<Job>,
  arm: (cut: () => Promise<void>) => Partial<Job> | undefined | Promise<Partial<Job> | undefined>,
) {
  let reached = () => {};
  const there = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const more = await arm(() => {
    reached();
    return new Promise(() => {});
  });
  const moves = createUnfinishedMoves(records);
  void stagedMove({
    from: at('a'),
    to: at('dir', 'b'),
    keepSource: false,
    replace: false,
    moves,
    ...job,
    ...more,
  }).catch(() => {});
  await there;
  before.clear();
  after.clear();
}
/** As the next start does: nothing that was cut off still holds its turn. */
async function recover() {
  vi.resetModules();
  const fresh = await import('./unfinished-moves');
  return fresh.createUnfinishedMoves(records).recover();
}
const inspecting = (cut: () => Promise<void>) => ({
  inspect: async () => {
    await cut();
    return null;
  },
});

describe('what an earlier version recorded by a name that is no place', () => {
  const staged = `.conduit-moving-${'0'.repeat(8)}`;
  /** `named` is the project as it was opened then: through a link, or in another case. */
  function recordedBy(named: string, folder = 'Dir') {
    put(at(folder, staged), 'mine');
    const record = { from: at(named, 'item'), staged: at(named, staged), copy: false };
    put(path.join(records, 'one.json'), JSON.stringify(record));
  }
  const link = (to: string, name: string) => fs.symlinkSync(at(to), at(name), 'junction');

  it.each(['link', 'case'] as const)('goes back once its project is open: %s', async (how) => {
    recordedBy(how === 'link' ? 'opened' : 'dir');
    if (how === 'link') link('Dir', 'opened');
    // Only a disk that takes both names for one has the second kind.
    else if (!fs.existsSync(at('dir'))) return;
    const moves = createUnfinishedMoves(records);
    expect(await moves.recover()).toEqual({ restored: 0, left: 1 });
    expect(fs.existsSync(at('Dir', 'item'))).toBe(false);
    expect(await moves.settle(() => [at('Dir')])).toEqual([]);
    expect(fs.readFileSync(at('Dir', 'item'), 'utf8')).toBe('mine');
    expect(left()).toEqual([]);
  });

  it('stays where it is outside the open projects, which is told once', async () => {
    recordedBy('opened', 'away');
    link('away', 'opened');
    put(at('Dir', 'x'), '');
    const moves = createUnfinishedMoves(records);
    await moves.recover();
    const [first, second] = [moves.settle(() => [at('Dir')]), moves.settle(() => [at('Dir')])];
    expect([await first, await second]).toEqual([[at('away', staged)], []]);
    expect(fs.existsSync(at('away', 'item'))).toBe(false);
    expect(left()).toEqual(['one.json']);
    // Its project is opened after all.
    expect(await moves.settle(() => [at('Dir'), at('opened')])).toEqual([]);
    expect(fs.readFileSync(at('away', 'item'), 'utf8')).toBe('mine');
  });

  const write = (record: object) =>
    put(path.join(records, 'one.json'), JSON.stringify({ copy: false, ...record }));

  it.each(['from', 'staged', 'to'] as const)(
    'stays when only its %s leads elsewhere',
    async (one) => {
      link('Dir', 'opened');
      link('away', 'other');
      const where = (name: string) => (name === one ? 'other' : 'opened');
      put(at('Dir', 'x'), '');
      put(at('away', 'x'), '');
      put(at(where('staged'), staged), 'mine');
      write({
        from: at(where('from'), 'item'),
        staged: at(where('staged'), staged),
        to: at(where('to'), 'new'),
      });
      const moves = createUnfinishedMoves(records);
      await moves.recover();
      const real = one === 'staged' ? 'away' : 'Dir';
      expect(await moves.settle(() => [at('Dir')])).toEqual([at(real, staged)]);
      expect(fs.readdirSync(at('Dir')).concat(fs.readdirSync(at('away')))).not.toContain('item');
      expect(left()).toEqual(['one.json']);
    },
  );

  it('is asked about by one window at a time', async () => {
    recordedBy('opened', 'away');
    link('away', 'opened');
    const moves = createUnfinishedMoves(records);
    await moves.recover();
    const steps: string[] = [];
    const window = (name: string) =>
      moves
        .settle(() => {
          steps.push(name);
          return [];
        })
        .then(() => steps.push(`${name} done`));
    await Promise.all([window('first'), window('second')]);
    expect(steps).toEqual(['first', 'first done', 'second', 'second done']);
  });

  it('keeps its record when it waits somewhere else than its name leads by now', async () => {
    recordedBy('opened');
    put(at('other', 'item'), 'another');
    link('other', 'opened');
    const moves = createUnfinishedMoves(records);
    await moves.recover();
    expect(await moves.settle(() => [at('Dir'), at('other')])).toEqual([]);
    expect(left()).toEqual(['one.json']);
  });

  it.each([
    ['its own', 'Dir'],
    ['another', 'other'],
  ])('finishes a move without a hidden name only for its own file: %s', async (_, leadsTo) => {
    for (const folder of ['Dir', 'other'])
      for (const name of ['old', 'new']) put(at(folder, name), 'text');
    link(leadsTo, 'opened');
    const idOf = (name: string) => {
      const { ino, dev } = fs.lstatSync(at('Dir', name), { bigint: true });
      return { ino: `${ino}`, dev: `${dev}` };
    };
    write({
      from: at('opened', 'old'),
      to: at('opened', 'new'),
      moving: true,
      made: { ...idOf('new'), source: idOf('old') },
    });
    const moves = createUnfinishedMoves(records);
    await moves.recover();
    expect(await moves.settle(() => [at('Dir'), at('other')])).toEqual([]);
    expect(fs.readdirSync(at('other'))).toEqual(['new', 'old']);
    expect(fs.readdirSync(at('Dir'))).toEqual(leadsTo === 'Dir' ? ['new'] : ['new', 'old']);
    expect(left()).toEqual(leadsTo === 'Dir' ? [] : ['one.json']);
  });

  it('goes back at a next try when its record could not be read after the first', async () => {
    recordedBy('opened');
    link('Dir', 'opened');
    const moves = createUnfinishedMoves(records);
    await moves.recover();
    for (const step of ['link', 'rename'])
      before.set(step, (from) => {
        if (path.basename(from) === staged) throw new Error('EACCES');
      });
    failOneRead('EIO');
    expect(await moves.settle(() => [at('Dir')])).toEqual([at('Dir', staged)]);
    expect(before.has('readFile')).toBe(false);
    failOneRead('EIO');
    expect(await moves.settle(() => [at('Dir')])).toEqual([]);
    expect(left()).toEqual(['one.json']);
    before.clear();
    expect(await moves.settle(() => [at('Dir')])).toEqual([]);
    expect(fs.readFileSync(at('Dir', 'item'), 'utf8')).toBe('mine');
    expect(left()).toEqual([]);
  });

  it.each([
    ['', false],
    [', also when its record could not be read for a moment', true],
  ])('comes back in no part when it was cut off while it was deleted%s', async (_, unread) => {
    put(at('Dir', 'a', 'x'), '');
    for (const name of [staged, 'item']) {
      put(at('Dir', 'b', name, 'one'), '1');
      put(at('Dir', 'b', name, 'two'), '2');
    }
    link('Dir', 'opened');
    const [from, to] = [at('opened', 'a', 'item'), at('opened', 'b', 'item')];
    write({ from, staged: at('opened', 'b', staged), to, moving: true });
    before.set('rm', async (item) => {
      if (path.basename(item) !== staged) return;
      fs.rmSync(path.join(item, 'one'));
      throw new Error('EACCES');
    });
    const moves = createUnfinishedMoves(records);
    await moves.recover();
    if (unread) failOneRead('EMFILE');
    for (let window = 0; window < 2; window++) await moves.settle(() => [at('Dir')]);
    expect(fs.existsSync(at('Dir', 'a', 'item'))).toBe(false);
    expect(left()).toEqual(['one.json']);
    before.clear();
    expect(await recover()).toMatchObject({ left: 0 });
    expect(fs.existsSync(at('Dir', 'b', staged))).toBe(false);
    expect(fs.readdirSync(at('Dir', 'b', 'item'))).toEqual(['one', 'two']);
  });
});

it('puts an item back that was waiting for its new name', async () => {
  for (const kind of ['file', 'folder']) {
    put(kind === 'file' ? at('a') : at('a', 'f'), 'x');
    await cutOff({}, inspecting);
    expect(fs.existsSync(at('a'))).toBe(false);
    expect(await recover()).toEqual({ restored: 1, left: 0 });
    expect(fs.readFileSync(kind === 'file' ? at('a') : at('a', 'f'), 'utf8')).toBe('x');
    expect(fs.readdirSync(at('dir'))).toEqual([]);
    expect(left()).toEqual([]);
    fs.rmSync(at('a'), { recursive: true });
  }
});

it('puts it back also when what it should replace is in the trash already', async () => {
  put(at('a'), 'mine');
  put(at('dir', 'b'), 'old');
  await cutOff({ replace: true, trash }, (cut) => {
    before.set('link', cut);
    return undefined;
  });
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readFileSync(at('a'), 'utf8')).toBe('mine');
});

it.each([false, true])(
  'leaves one item when it had its new name already, another one than asked: %s',
  async (other) => {
    put(at('a'), 'mine');
    if (other) put(at('dir', 'b'), 'taken');
    await cutOff({ next: () => at('dir', 'b (1)') }, (cut) => {
      before.set('unlink', cut);
      return undefined;
    });
    expect(await recover()).toEqual({ restored: 1, left: 0 });
    expect(fs.existsSync(at('a'))).toBe(false);
    expect(fs.readdirSync(at('dir')).sort()).toEqual(other ? ['b', 'b (1)'] : ['b']);
    expect(fs.readFileSync(at('dir', other ? 'b (1)' : 'b'), 'utf8')).toBe('mine');
  },
);

it('removes an unfinished copy and leaves the original', async () => {
  put(at('a', 'f'), 'x');
  await cutOff({ keepSource: true }, inspecting);
  expect(fs.readdirSync(at('dir'))).toHaveLength(1);
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readdirSync(at('dir'))).toEqual([]);
  expect(fs.readFileSync(at('a', 'f'), 'utf8')).toBe('x');
});

it('leaves the original in its place while it is copied to another drive', async () => {
  put(at('a', 'f'), 'x');
  await cutOff({}, (cut) => {
    before.set('rename', otherDrive);
    return inspecting(cut);
  });
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readFileSync(at('a', 'f'), 'utf8')).toBe('x');
  expect(fs.readdirSync(at('dir'))).toEqual([]);
});

it('deletes the rest of an original that was being deleted', async () => {
  put(at('a', 'f'), 'x');
  await cutOff({}, (cut) => {
    before.set('rename', otherDrive);
    before.set('rm', (item) => (item.startsWith(root) ? cut() : undefined));
    return undefined;
  });
  const [aside] = fs.readdirSync(root).filter((e) => e !== 'dir');
  fs.rmSync(at(aside, 'f'));
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readdirSync(root)).toEqual(['dir']);
  expect(fs.readFileSync(at('dir', 'b', 'f'), 'utf8')).toBe('x');
});

it('never overwrites what has the old name by now, and tries again another time', async () => {
  put(at('a'), 'mine');
  await cutOff({}, inspecting);
  put(at('a'), 'theirs');
  expect(await recover()).toEqual({ restored: 0, left: 1 });
  const [waiting] = fs.readdirSync(at('dir'));
  expect(fs.readFileSync(at('dir', waiting), 'utf8')).toBe('mine');
  expect(fs.readFileSync(at('a'), 'utf8')).toBe('theirs');
  fs.rmSync(at('a'));
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readFileSync(at('a'), 'utf8')).toBe('mine');
});

it('waits for a drive that is not there', async () => {
  put(at('a'), 'x');
  await cutOff({}, inspecting);
  fs.renameSync(at('dir'), at('unplugged'));
  expect(await recover()).toEqual({ restored: 0, left: 1 });
  fs.renameSync(at('unplugged'), at('dir'));
  expect(await recover()).toEqual({ restored: 1, left: 0 });
});

it('keeps no record of what is finished, refused or put back', async () => {
  const moves = createUnfinishedMoves(records);
  const job = { from: put(at('a'), 'x'), replace: false, moves };
  await stagedMove({ ...job, to: at('b'), keepSource: true });
  const inspect = async () => 'Refused.';
  await expect(stagedMove({ ...job, to: at('c'), keepSource: false, inspect })).rejects.toThrow();
  await stagedMove({ ...job, to: at('c'), keepSource: false });
  before.set('rename', otherDrive);
  await stagedMove({ ...job, from: at('c'), to: at('dir', 'd'), keepSource: false });
  expect(left()).toEqual([]);
  expect(fs.readdirSync(root).sort()).toEqual(['b', 'dir']);
});

it('changes nothing when the move cannot be recorded', async () => {
  fs.writeFileSync(records, 'a file where the folder should be');
  const from = put(at('a'), 'x');
  const moves = createUnfinishedMoves(records);
  await expect(
    stagedMove({ from, to: at('b'), keepSource: false, replace: false, moves }),
  ).rejects.toThrow();
  expect(fs.readdirSync(root)).toEqual(['a']);
});

it('touches nothing but a waiting item, whatever a record says', async () => {
  const mine = put(at('mine'), 'x');
  fs.mkdirSync(records);
  const record = { from: at('a'), staged: mine, copy: true };
  fs.writeFileSync(path.join(records, '1.json'), JSON.stringify(record));
  fs.writeFileSync(path.join(records, '2.json'), '{"from":');
  expect(await recover()).toEqual({ restored: 0, left: 0 });
  expect(fs.readFileSync(mine, 'utf8')).toBe('x');
  expect(left()).toEqual([]);
  expect(await recover()).toEqual({ restored: 0, left: 0 });
});

/** A file whose copy takes more than one write, so that a cut can fall between them. */
const LONG = 'x'.repeat(3 * 1024 * 1024);
const noLinks = () => {
  before.set('link', () => {
    throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
  });
};
/** Stops at the second write into a file with this name. */
async function cutWrite(file: string, cut: () => Promise<void>) {
  const probe = await fs.promises.open(records + '-probe', 'w');
  const handles = Object.getPrototypeOf(probe);
  await probe.close();
  const real = handles.write;
  let writes = 0;
  const spy = vi.spyOn(handles, 'write').mockImplementation(async function (
    this: unknown,
    ...args
  ) {
    if (fs.existsSync(file) && ++writes === 2) {
      spy.mockRestore();
      await cut();
    }
    return real.apply(this, args);
  });
}

it.each([
  ['in one step', { direct: true }],
  ['by way of a waiting place', {}],
  ['for a copy', { keepSource: true }],
])(
  'removes a cut-off file under the new name, on a drive without hard links: %s',
  async (_, more) => {
    put(at('a'), LONG);
    await cutOff(more, async (cut) => {
      noLinks();
      await cutWrite(at('dir', 'b'), cut);
      return undefined;
    });
    expect(fs.statSync(at('dir', 'b')).size).toBeLessThan(LONG.length);
    expect(await recover()).toEqual({ restored: 1, left: 0 });
    expect(fs.readdirSync(at('dir'))).toEqual([]);
    expect(fs.readFileSync(at('a'), 'utf8')).toBe(LONG);
    expect(left()).toEqual([]);
  },
);

it.each(['another file', 'an edit'])('keeps %s that has the new name by now', async (kind) => {
  put(at('a'), LONG);
  await cutOff({}, async (cut) => {
    noLinks();
    await cutWrite(at('dir', 'b'), cut);
    return undefined;
  });
  if (kind === 'an edit') fs.appendFileSync(at('dir', 'b'), 'theirs');
  // The same start as the item has, so only the file itself tells them apart.
  else fs.renameSync(put(at('temp'), 'xxx'), at('dir', 'b'));
  const theirs = fs.readFileSync(at('dir', 'b'), 'utf8');
  await recover();
  expect(fs.readFileSync(at('dir', 'b'), 'utf8')).toBe(theirs);
  expect(fs.readFileSync(at('a'), 'utf8')).toBe(LONG);
});

it('leaves one item when a drive without hard links had the whole copy', async () => {
  put(at('a'), 'mine');
  await cutOff({}, (cut) => {
    noLinks();
    before.set('unlink', cut);
    return undefined;
  });
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readdirSync(root)).toEqual(['dir']);
  expect(fs.readdirSync(at('dir'))).toEqual(['b']);
});

it('leaves one item also when the move takes one step there, and no record of it', async () => {
  put(at('a'), 'mine');
  await cutOff({ direct: true }, (cut) => {
    noLinks();
    before.set('rename', (from) => (from === at('a') ? cut() : undefined));
    return undefined;
  });
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readdirSync(root)).toEqual(['dir']);
  expect(fs.readFileSync(at('dir', 'b'), 'utf8')).toBe('mine');
  noLinks();
  const moves = createUnfinishedMoves(records);
  const job = { from: at('dir', 'b'), to: at('c'), keepSource: false, replace: false, moves };
  await stagedMove({ ...job, direct: true });
  expect(left()).toEqual([]);
});

it('leaves nothing under the new name when the drive is full', async () => {
  put(at('a'), LONG);
  noLinks();
  await cutWrite(at('dir', 'b'), async () => {
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
  });
  const moves = createUnfinishedMoves(records);
  const job = { from: at('a'), to: at('dir', 'b'), keepSource: false, replace: false, moves };
  await expect(stagedMove({ ...job, direct: true })).rejects.toThrow('ENOSPC');
  expect(fs.readdirSync(root)).toEqual(['a']);
  expect(left()).toEqual([]);
});

/** Stops a move to another drive once the item has its new name, before or after the original is out of the way. */
const cutLate = (step: 'named' | 'placed' | 'aside') =>
  cutOff({}, (cut) => {
    before.set('rename', (from, to) => {
      otherDrive(from, to);
      return from === at('a') && step === 'placed' && path.dirname(to) === root ? cut() : undefined;
    });
    const last = (from: string, to: string) =>
      step === 'aside' ? from === at('a') : step === 'named' && to === at('dir', 'b');
    after.set('rename', (from, to) => (last(from, to) ? cut() : undefined));
    return undefined;
  });
it.each(['named', 'placed', 'aside'] as const)(
  'finishes a move to another drive when both are alike: %s',
  async (step) => {
    put(at('a', 'deep', 'f'), 'x');
    fs.symlinkSync('nowhere', at('a', 'link'));
    await cutLate(step);
    expect(await recover()).toEqual({ restored: 1, left: 0 });
    expect(fs.readdirSync(root)).toEqual(['dir']);
    expect(fs.readFileSync(at('dir', 'b', 'deep', 'f'), 'utf8')).toBe('x');
    expect(left()).toEqual([]);
  },
);
it.each([
  ['named', 'a/deep/f'],
  ['placed', 'dir/b/deep/f'],
  ['placed', 'a/deep/f'],
  ['placed', 'a/deep/more'],
  ['aside', 'dir/b/deep/f'],
] as const)('keeps both when they are not alike: %s, %s', async (step, changed) => {
  put(at('a', 'deep', 'f'), 'x');
  await cutLate(step);
  put(at(...changed.split('/')), 'y');
  const taken = vi.fn();
  before.set('rename', (from) => void (from === at('a') && taken()));
  await recover();
  expect(taken).not.toHaveBeenCalled();
  expect(fs.existsSync(at('a', 'deep', 'f'))).toBe(true);
  expect(fs.existsSync(at('dir', 'b', 'deep', 'f'))).toBe(true);
  expect(fs.readdirSync(root).sort()).toEqual(['a', 'dir']);
  expect(left()).toEqual([]);
});

it('never takes a file that was there before for the item it moved', async () => {
  put(at('a'), 'same');
  put(at('dir', 'b'), 'same');
  await cutOff({}, (cut) => {
    before.set('rename', otherDrive);
    return inspecting(cut);
  });
  await recover();
  expect(fs.readFileSync(at('a'), 'utf8')).toBe('same');
  expect(fs.readdirSync(at('dir'))).toEqual(['b']);
});

/** What reaches the disk, in order, beside the renames. */
async function diskOf(run: () => Promise<void>) {
  const steps: string[] = [];
  const probe = await fs.promises.open(records + '-probe', 'w');
  const handles = Object.getPrototypeOf(probe);
  await probe.close();
  const real = handles.sync;
  const spy = vi.spyOn(handles, 'sync').mockImplementation(async function (this: unknown) {
    const { fd } = this as fs.promises.FileHandle;
    steps.push(`flush ${name(fs.readlinkSync(`/proc/self/fd/${fd}`))}`);
    return real.apply(this);
  });
  const note = after.get('rename');
  after.set('rename', async (from, to) => {
    await note?.(from, to);
    steps.push(`${name(from)} -> ${name(to)}`);
  });
  before.set('rm', (item) => void (item.startsWith(root) && steps.push(`delete ${name(item)}`)));
  await run();
  spy.mockRestore();
  return steps;
}
const disk = (job: Partial<Job>) =>
  diskOf(async () => {
    const moves = createUnfinishedMoves(records);
    const more = { keepSource: false, replace: false, moves, ...job };
    await stagedMove({ from: at('a'), to: at('dir', 'b'), ...more });
  });
const name = (file: string) =>
  file === records
    ? 'records'
    : file.startsWith(records)
      ? `record${path.extname(file)}`
      : path.relative(root, file).replace(/\.conduit-moving-[\w-]+/, 'waiting');
it.runIf(process.platform === 'linux')(
  'has the record on the disk before the item moves',
  async () => {
    put(at('a'), 'x');
    const steps = await disk({});
    expect(steps.slice(0, 4)).toEqual([
      'flush record.tmp',
      'record.tmp -> record.json',
      'flush records',
      'a -> dir/waiting',
    ]);
  },
);
it.runIf(process.platform === 'linux')(
  'has the copy on the disk before the original on another drive goes',
  async () => {
    put(at('a', 'f'), 'x');
    before.set('rename', otherDrive);
    const steps = await disk({});
    const taken = steps.indexOf('a -> waiting');
    expect(taken).toBeGreaterThan(0);
    for (const step of ['flush dir/waiting/f', 'flush dir/waiting', 'flush dir']) {
      expect(steps, step).toContain(step);
      expect(steps.lastIndexOf(step), step).toBeLessThan(taken);
    }
    expect(steps.lastIndexOf('flush dir')).toBeGreaterThan(steps.indexOf('dir/waiting -> dir/b'));
  },
);

it.runIf(process.platform === 'linux')(
  'has the copy on the disk before the original goes, on a drive without hard links',
  async () => {
    put(at('a'), 'x');
    noLinks();
    const steps = await disk({ direct: true });
    expect(steps).toContain('flush dir/b');
    expect(steps.indexOf('flush dir/b')).toBeLessThan(steps.indexOf('a -> waiting'));
  },
);

it('believes no record that was only half replaced', async () => {
  const staged = put(at('.conduit-moving-1'), 'x');
  fs.mkdirSync(records);
  const record = { from: at('a'), staged };
  const write = (file: string, copy: boolean) =>
    fs.writeFileSync(path.join(records, file), JSON.stringify({ ...record, copy }));
  write('1.json.tmp', true);
  expect(await recover()).toEqual({ restored: 0, left: 0 });
  expect(fs.readFileSync(staged, 'utf8')).toBe('x');
  write('1.json', false);
  write('1.json.tmp', true);
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readFileSync(at('a'), 'utf8')).toBe('x');
  expect(left()).toEqual([]);
});

it.each(['EACCES', 'EMFILE', 'EIO'])(
  'keeps a record that could not be read, and puts its item back at the next start: %s',
  async (code) => {
    put(at('a'), 'mine');
    await cutOff({}, inspecting);
    failOneRead(code);
    expect(await recover()).toEqual({ restored: 0, left: 1 });
    expect(left()).toHaveLength(1);
    expect(await recover()).toEqual({ restored: 1, left: 0 });
    expect(fs.readFileSync(at('a'), 'utf8')).toBe('mine');
    expect(left()).toEqual([]);
  },
);

it('has nothing to do for a record that is gone or makes no sense', async () => {
  for (const [name, text] of Object.entries({ gone: '{}', half: '{"from":', other: '{}' }))
    put(path.join(records, `${name}.json`), text);
  failOneRead('ENOENT');
  expect(await recover()).toEqual({ restored: 0, left: 0 });
  expect(left()).toEqual([]);
});

const waitingAt = (folder: string) =>
  fs.readdirSync(folder).filter((entry) => entry.startsWith('.conduit-moving-'));
/** An unmounted drive can leave its folder behind, empty. */
async function withoutDrive(folder: string, run: () => Promise<void>) {
  fs.renameSync(folder, `${root}-drive`);
  fs.mkdirSync(folder);
  await run();
  fs.rmdirSync(folder);
  fs.renameSync(`${root}-drive`, folder);
}

it('waits for a drive that left its empty folder behind', async () => {
  put(at('disk', 'a'), 'x');
  await cutOff({ from: at('disk', 'a'), to: at('disk', 'dir', 'b') }, inspecting);
  fs.renameSync(at('disk', 'dir'), `${root}-drive`);
  fs.mkdirSync(at('disk', 'dir'));
  expect(await recover()).toEqual({ restored: 0, left: 1 });
  fs.rmdirSync(at('disk', 'dir'));
  fs.renameSync(`${root}-drive`, at('disk', 'dir'));
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readFileSync(at('disk', 'a'), 'utf8')).toBe('x');
  expect(left()).toEqual([]);
});

it('waits for the drive of an original that was taken out of the way', async () => {
  put(at('disk', 'a'), 'x');
  await cutOff({ from: at('disk', 'a') }, (cut) => {
    before.set('rename', otherDrive);
    after.set('rename', (from) => (from === at('disk', 'a') ? cut() : undefined));
    return undefined;
  });
  put(at('dir', 'b'), 'changed since');
  await withoutDrive(at('disk'), async () => {
    expect(await recover()).toEqual({ restored: 0, left: 1 });
  });
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readdirSync(at('disk'))).toEqual(['a']);
});

it('keeps no record of a deleted original when only the record was left', async () => {
  put(at('a'), 'x');
  await cutOff({}, (cut) => {
    before.set('rename', otherDrive);
    after.set('rm', (item) => (item.startsWith(root) ? cut() : undefined));
    return undefined;
  });
  expect(left()).toHaveLength(1);
  expect(await recover()).toEqual({ restored: 0, left: 0 });
  expect(left()).toEqual([]);
});

/** Stops once this file was made and nothing more is recorded of it. */
const cutAtMade = (file: string, cut: () => Promise<void>) =>
  before.set('rename', (_, to) =>
    to.startsWith(records) && fs.statSync(file, { throwIfNoEntry: false })?.size === 0
      ? cut()
      : undefined,
  );
it.each([
  ['in one step', { direct: true }],
  ['by way of a waiting place', {}],
  ['for a copy', { keepSource: true }],
])('removes the empty file that a cut left under the new name: %s', async (_, more) => {
  put(at('a'), 'mine');
  await cutOff(more, (cut) => {
    noLinks();
    cutAtMade(at('dir', 'b'), cut);
    return undefined;
  });
  expect(fs.statSync(at('dir', 'b')).size).toBe(0);
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readdirSync(at('dir'))).toEqual([]);
  expect(fs.readFileSync(at('a'), 'utf8')).toBe('mine');
  expect(left()).toEqual([]);
});

it('puts an item back after a cut while a refused move was putting it back', async () => {
  put(at('a'), 'mine');
  await cutOff({ inspect: async () => 'Refused.' }, (cut) => {
    noLinks();
    cutAtMade(at('a'), cut);
    return undefined;
  });
  expect(fs.statSync(at('a')).size).toBe(0);
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readFileSync(at('a'), 'utf8')).toBe('mine');
  expect(fs.readdirSync(at('dir'))).toEqual([]);
});

/** Recovers and is cut off again at the moment that `arm` picks. */
async function cutRecovery(arm: (cut: () => Promise<void>) => void) {
  await new Promise<void>((resolve) => {
    arm(() => {
      resolve();
      return new Promise(() => {});
    });
    void recover();
  });
  before.clear();
  after.clear();
}

it('puts an item back after a cut while a start was putting it back', async () => {
  put(at('a'), 'mine');
  await cutOff({}, inspecting);
  await cutRecovery((cut) => {
    noLinks();
    cutAtMade(at('a'), cut);
  });
  expect(fs.statSync(at('a')).size).toBe(0);
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readFileSync(at('a'), 'utf8')).toBe('mine');
  expect(fs.readdirSync(at('dir'))).toEqual([]);
});

it.each(['file', 'link'])('removes the hidden name of a %s that is back already', async (kind) => {
  if (kind === 'file') put(at('a'), 'mine');
  else fs.symlinkSync('nowhere', at('a'));
  await cutOff({}, inspecting);
  await cutRecovery((cut) => before.set('unlink', cut));
  expect(waitingAt(at('dir'))).toHaveLength(1);
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readdirSync(root).sort()).toEqual(['a', 'dir']);
  expect(fs.readdirSync(at('dir'))).toEqual([]);
  expect(left()).toEqual([]);
});

/** Some drives number their files anew each time they are mounted. */
function renumber() {
  const [file] = left();
  const record = JSON.parse(fs.readFileSync(path.join(records, file), 'utf8'));
  record.made.ino += '1';
  record.made.source.ino += '1';
  fs.writeFileSync(path.join(records, file), JSON.stringify(record));
}
it.each([{ direct: true }, {}])(
  'removes a cut-off file on a drive that numbers its files anew: %j',
  async (more) => {
    put(at('a'), LONG);
    await cutOff(more, async (cut) => {
      noLinks();
      await cutWrite(at('dir', 'b'), cut);
      return undefined;
    });
    renumber();
    expect(await recover()).toEqual({ restored: 1, left: 0 });
    expect(fs.readdirSync(at('dir'))).toEqual([]);
    expect(fs.readFileSync(at('a'), 'utf8')).toBe(LONG);
  },
);

it.each(['a', 'dir/b'])(
  'keeps both when %s changes while a start is finishing the move',
  async (changed) => {
    put(at('a', 'f'), 'x');
    await cutLate('named');
    let aside = '';
    after.set('rename', (from, to) => {
      if (from !== at('a')) return;
      aside = to;
      put(path.join(changed === 'a' ? aside : at(changed), 'f'), 'newer');
    });
    await recover();
    expect(aside).not.toBe('');
    expect(fs.readFileSync(at('a', 'f'), 'utf8')).toBe(changed === 'a' ? 'newer' : 'x');
    expect(fs.readFileSync(at('dir', 'b', 'f'), 'utf8')).toBe(changed === 'a' ? 'x' : 'newer');
    expect(fs.readdirSync(root).sort()).toEqual(['a', 'dir']);
  },
);

it.each(['named', 'aside'] as const)(
  'goes on deleting an original when a start was cut off at it: %s',
  async (step) => {
    put(at('a', 'f'), 'x');
    put(at('a', 'g'), 'y');
    await cutLate(step);
    await cutRecovery((cut) =>
      before.set('rm', (item) => (item.startsWith(root) ? cut() : undefined)),
    );
    const [aside] = waitingAt(root);
    fs.rmSync(at(aside, 'f'));
    expect(await recover()).toEqual({ restored: 1, left: 0 });
    expect(fs.readdirSync(root)).toEqual(['dir']);
    expect(fs.readdirSync(at('dir', 'b'))).toEqual(['f', 'g']);
  },
);

it.runIf(process.platform === 'linux').each(['another drive', 'no hard links'])(
  'has the item on the disk before a start deletes the other one: %s',
  async (kind) => {
    const isFolder = kind === 'another drive';
    put(isFolder ? at('a', 'f') : at('a'), 'x');
    if (isFolder) await cutLate('named');
    else
      await cutOff({}, (cut) => {
        noLinks();
        before.set('unlink', cut);
        return undefined;
      });
    const steps = await diskOf(async () => void (await recover()));
    const deleted = steps.findIndex((step) => step.startsWith('delete'));
    expect(deleted).toBeGreaterThan(0);
    expect(steps.slice(0, deleted)).toContain(isFolder ? 'flush dir/b/f' : 'flush dir/b');
  },
);

it("never records somebody else's empty file as the one it makes", async () => {
  put(at('a'), 'mine');
  put(at('dir', 'b'), '');
  noLinks();
  const made: string[] = [];
  before.set('rename', (from, to) => {
    if (!to.startsWith(records)) return;
    const record = JSON.parse(fs.readFileSync(from, 'utf8'));
    if (record.made) made.push(path.basename(record.to));
  });
  const moves = createUnfinishedMoves(records);
  const job = { from: at('a'), to: at('dir', 'b'), keepSource: false, replace: false, moves };
  expect(await stagedMove({ ...job, next: () => at('dir', 'b (1)') })).toBe(at('dir', 'b (1)'));
  expect(new Set(made)).toEqual(new Set(['b (1)']));
});

it('keeps a file with content that another program made just before', async () => {
  put(at('a'), 'mine');
  await cutOff({}, (cut) => {
    noLinks();
    after.set('rename', (_, to) =>
      to.startsWith(records) && fs.readFileSync(to, 'utf8').includes('"next"') ? cut() : undefined,
    );
    return undefined;
  });
  put(at('dir', 'b'), 'mi');
  expect(await recover()).toEqual({ restored: 1, left: 0 });
  expect(fs.readFileSync(at('dir', 'b'), 'utf8')).toBe('mi');
  expect(fs.readFileSync(at('a'), 'utf8')).toBe('mine');
});

it('keeps a waiting link when another link has its old name by now', async () => {
  fs.symlinkSync('nowhere', at('a'));
  await cutOff({}, inspecting);
  fs.symlinkSync('elsewhere', at('a'));
  expect(await recover()).toEqual({ restored: 0, left: 1 });
  const [waiting] = waitingAt(at('dir'));
  expect(fs.readlinkSync(at('dir', waiting))).toBe('nowhere');
  expect(fs.readlinkSync(at('a'))).toBe('elsewhere');
});
