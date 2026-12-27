import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { writeFile } from './file-service';

// A save whose folder changes at one of its steps. The project is opened through a link.
const windows = process.platform === 'win32';
const hashOf = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const lead = (to: string, at: string) => fs.symlinkSync(to, at, windows ? 'junction' : null);
const after = vi.hoisted(() => ({ read: (_file: string) => {} }));
vi.mock('./open-regular', async (original) => {
  const real = await original<typeof import('./open-regular')>();
  return {
    ...real,
    async openResolved(file: string) {
      const opened = await real.openResolved(file);
      after.read(file);
      return opened;
    },
  };
});

let project: string;
let opened: string;
let away: string;
const at = (...parts: string[]) => path.join(project, ...parts);
beforeEach(() => {
  let side: string;
  [project, away, side] = ['save-project-', 'save-away-', 'save-side-'].map((name) =>
    fs.realpathSync.native(testTempDir(name)),
  );
  opened = path.join(side, 'opened');
  for (const folder of ['a', 'b']) fs.mkdirSync(at(folder));
  fs.writeFileSync(at('a', 'item'), 'first');
  fs.writeFileSync(at('b', 'item'), 'first');
  lead(at('a'), opened);
  after.read = () => {};
  vi.restoreAllMocks();
});
/** The name the file was opened by leads to another folder of the project. */
function leadElsewhere() {
  fs.rmSync(opened);
  lead(at('b'), opened);
}
/** A save from another device. `then` runs when its access is asked for the nth time. */
function fromElsewhere(name: string, expected: string | null, nth: number, then: () => void) {
  let asked = 0;
  return writeFile(path.join(opened, name), 'second', [project, opened], undefined, undefined, {
    expected,
    async stillAllowed() {
      if (++asked === nth) then();
      return true;
    },
  });
}
const lost = { ok: false, error: 'You can no longer save this file.' };
const unchanged = () => {
  for (const folder of ['a', 'b'])
    expect(fs.readFileSync(at(folder, 'item'), 'utf8')).toBe('first');
};

it('saves over the file it was asked for', async () => {
  expect(await fromElsewhere('item', hashOf('first'), 0, () => {})).toMatchObject({ ok: true });
  expect(fs.readFileSync(at('a', 'item'), 'utf8')).toBe('second');
});

it('replaces nothing once its name leads elsewhere, and says nothing about the file', async () => {
  const save = fromElsewhere('item', hashOf('first'), 2, () => {
    leadElsewhere();
    fs.writeFileSync(at('a', 'item'), 'newer');
  });
  expect(await save).toEqual(lost);
  expect(fs.readFileSync(at('a', 'item'), 'utf8')).toBe('newer');
});

it('replaces nothing when its name leads elsewhere after the last comparison', async () => {
  let reads = 0;
  after.read = () => {
    if (++reads === 2) leadElsewhere();
  };
  expect(await fromElsewhere('item', hashOf('first'), 0, () => {})).toEqual(lost);
  expect(reads).toBe(2);
  unchanged();
});

it('makes no folder once its name leads elsewhere', async () => {
  expect(await fromElsewhere('new/item', null, 1, leadElsewhere)).toEqual(lost);
  expect(fs.existsSync(at('a', 'new'))).toBe(false);
});

it('goes no further once its name leads elsewhere after its folder was made', async () => {
  const mkdir = fs.promises.mkdir;
  vi.spyOn(fs.promises, 'mkdir').mockImplementationOnce((async (...args: [string]) => {
    await mkdir(...args);
    leadElsewhere();
  }) as never);
  const allowed = vi.fn();
  expect(await fromElsewhere('new/item', null, 2, allowed)).toEqual(lost);
  expect(allowed).not.toHaveBeenCalled();
});

/** Right before the finished text gets its name. Windows keeps no mode, so a save sets none there. */
function beforeName(then: (temp: string) => void) {
  const chmod = fs.promises.chmod;
  vi.spyOn(fs.promises, 'chmod').mockImplementationOnce((async (file: string, mode: number) => {
    await chmod(file, mode);
    then(file);
  }) as never);
}

it.skipIf(windows)('saves nothing here once its name leads elsewhere', async () => {
  beforeName(leadElsewhere);
  const save = await writeFile(path.join(opened, 'item'), 'second', [project, opened]);
  expect(save).toMatchObject({ ok: false });
  unchanged();
});

it.skipIf(windows)('puts no link in place of a file', async () => {
  fs.writeFileSync(path.join(away, 'theirs'), 'theirs');
  beforeName((temp) => {
    fs.rmSync(temp);
    lead(path.join(away, 'theirs'), temp);
  });
  const save = await writeFile(path.join(opened, 'item'), 'second', [project, opened]);
  expect(save).toMatchObject({ ok: false });
  expect(fs.lstatSync(at('a', 'item')).isFile()).toBe(true);
  unchanged();
});
