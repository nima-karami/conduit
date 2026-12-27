import type * as sync from 'node:fs';
import {
  appendFileSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import type * as promises from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { silentPipe, withoutWaiting } from '../../../test/helpers/silent-pipe';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { openRegular, openResolved, readRegular, readRegularSync } from './open-regular';

/** What happens right after a file was opened. */
let afterOpen = () => {};
/** What happens right after a file's real path was asked. */
let afterRealPath = () => {};
/** The most that one read gives, and what happens after it. */
let atMost = Number.POSITIVE_INFINITY;
let afterRead = () => {};
vi.mock('node:fs', async (original) => {
  const real = await original<typeof sync>();
  const readSync = (file: number, into: Buffer, at: number, length: number) => {
    const count = real.readSync(file, into, at, Math.min(length, atMost), null);
    afterRead();
    return count;
  };
  return { ...real, readSync };
});
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof promises>();
  const open: typeof real.open = async (...args) => {
    const file = await real.open(...args);
    afterOpen();
    const read = file.read.bind(file) as (
      ...of: [Buffer, number, number]
    ) => ReturnType<typeof file.read>;
    file.read = (async (into: Buffer, at: number, length: number) => {
      const result = await read(into, at, Math.min(length, atMost));
      afterRead();
      return result;
    }) as typeof file.read;
    return file;
  };
  const realpath = async (name: string) => {
    const found = await real.realpath(name);
    afterRealPath();
    return found;
  };
  return { ...real, open, realpath };
});

let dir: string;
const at = (name: string) => path.join(dir, name);
beforeEach(() => {
  afterOpen = () => {};
  afterRealPath = () => {};
  afterRead = () => {};
  atMost = Number.POSITIVE_INFINITY;
  dir = realpathSync.native(testTempDir('open-regular-'));
  writeFileSync(at('page'), 'page');
  writeFileSync(at('secret'), 'secret');
});

it('opens the file that was checked', async () => {
  const file = await openResolved(at('page'));
  expect(await file?.readFile('utf8')).toBe('page');
  await file?.close();
});

it.skipIf(process.platform === 'win32')(
  'refuses a file that stood in for the checked one only while it was opened',
  async () => {
    renameSync(at('page'), at('kept'));
    symlinkSync(at('secret'), at('page'));
    expect(await openResolved(at('page'))).toBeNull();
    afterOpen = () => {
      rmSync(at('page'));
      renameSync(at('kept'), at('page'));
    };
    expect(await openResolved(at('page'))).toBeNull();
  },
);

it.skipIf(process.platform === 'win32')('opens a file only at the path it was given', async () => {
  for (const name of ['real', 'other']) {
    mkdirSync(at(name));
    writeFileSync(at(`${name}/page`), name);
  }
  const point = (name: string) => {
    rmSync(at('folder'), { recursive: true });
    if (name === 'real') {
      mkdirSync(at('folder'));
      writeFileSync(at('folder/page'), name);
    } else symlinkSync(at(name), at('folder'));
  };
  symlinkSync(at('other'), at('folder'));
  afterOpen = () => point('real');
  afterRealPath = () => point('other');
  expect(await openResolved(at('folder/page'))).toBeNull();
});

it.skipIf(process.platform === 'win32')(
  'says that a file is gone when its link leads nowhere',
  async () => {
    symlinkSync(at('gone'), at('link'));
    await expect(openResolved(at('link'))).rejects.toMatchObject({ code: 'ENOENT' });
  },
);

it('opens no folder, and tells the size of a file that is over the limit', async () => {
  mkdirSync(at('folder'));
  await expect(openRegular(at('folder'))).rejects.toThrow();
  expect(await readRegular(at('page'), 3)).toBe(4);
  expect(String(await readRegular(at('page'), 4))).toBe('page');
});

it.each([
  ['at once', async (file: string, max: number) => readRegularSync(file, max)],
  ['with waiting', (file: string, max: number) => readRegular(file, max)],
])('reads on when a read gives little and while the file grows: %s', async (_, read) => {
  atMost = 1;
  expect(String(await read(at('page'), 100))).toBe('page');
  let more = 3;
  afterRead = () => {
    if (more-- > 0) appendFileSync(at('page'), '+');
  };
  expect(String(await read(at('page'), 100))).toBe('page+++');
  more = 100;
  expect(await read(at('page'), 20)).toBeGreaterThan(20);
});

it('reads a file at once, up to the limit', () => {
  expect(readRegularSync(at('page'), 3)).toBe(4);
  expect(String(readRegularSync(at('page'), 4))).toBe('page');
  expect(() => readRegularSync(at('none'), 4)).toThrow(/ENOENT/);
  expect(() => readRegularSync(dir, 4)).toThrow();
});

it.skipIf(process.platform === 'win32')('never waits for a pipe', async () => {
  silentPipe(at('pipe'));
  await withoutWaiting(() => expect(() => readRegularSync(at('pipe'), 4)).toThrow(/regular/));
  await withoutWaiting(() => expect(readRegular(at('pipe'), 4)).rejects.toThrow(/regular/));
});

it.skipIf(process.platform === 'win32')('makes no room for a file that is far too large', () => {
  writeFileSync(at('sparse'), '');
  truncateSync(at('sparse'), 2 ** 43);
  expect(readRegularSync(at('sparse'), 4)).toBe(2 ** 43);
});

// The system makes this one up as it is read: it says it is empty, and has megabytes. Never use one
// without an end here: a reader that lost its limit would fill the machine's memory.
it.runIf(process.platform === 'linux')(
  'stops at the limit in a file that hides its size',
  async () => {
    const hidden = '/proc/kallsyms';
    expect(statSync(hidden).size).toBe(0);
    for (const read of [readRegularSync(hidden, 10), await readRegular(hidden, 10)]) {
      expect(read).toBeGreaterThan(10);
      expect(read).toBeLessThan(2 ** 20);
    }
  },
);
