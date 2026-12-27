import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { readDir, writeFile } from './file-service';

// Windows refuses a rename over a file that a watcher or a scanner holds open for a moment.
const held = vi.hoisted(() => ({ meanwhile: () => {} }));
vi.mock('../atomic-write', async (original) => {
  const real = await original<typeof import('../atomic-write')>();
  return {
    ...real,
    renameWithSharingRetry: (source: string, target: string, rename = fs.promises.rename) =>
      real.renameWithSharingRetry(source, target, rename, async () => held.meanwhile(), 'win32'),
  };
});
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return { ...real, renameSync: vi.fn(real.renameSync) };
});

const refused = () => Object.assign(Error('EPERM: held open'), { code: 'EPERM' });
const hashOf = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

function kept() {
  const root = testTempDir('held-save-');
  const file = join(root, 'kept.txt');
  fs.writeFileSync(file, 'first');
  return { root, file, left: () => fs.readdirSync(root) };
}

/** A save from another computer, over a file that is held at the first try. */
function fromElsewhere(meanwhile: (file: string) => void) {
  const { root, file, left } = kept();
  let allowed = true;
  held.meanwhile = () => meanwhile(file);
  vi.mocked(fs.renameSync).mockImplementationOnce(() => {
    throw refused();
  });
  const save = writeFile(file, 'second', [root], undefined, undefined, {
    expected: hashOf('first'),
    stillAllowed: async () => allowed,
  });
  return { file, left, save, removePermission: () => (allowed = false) };
}

afterEach(() => {
  held.meanwhile = () => {};
  vi.restoreAllMocks();
});

it('saves a file that was held open for a moment', async () => {
  const { root, file } = kept();
  const rename = vi
    .mocked(fs.renameSync)
    .mockClear()
    .mockImplementationOnce(() => {
      throw refused();
    });
  expect(await writeFile(file, 'second', [root])).toMatchObject({ ok: true });
  expect(fs.readFileSync(file, 'utf8')).toBe('second');
  expect(rename).toHaveBeenCalledTimes(2);
});

it('puts nothing in a folder that became a link while it waited', async () => {
  const { root, file } = kept();
  const away = testTempDir('held-away-');
  fs.writeFileSync(join(away, 'kept.txt'), 'theirs');
  vi.mocked(fs.renameSync).mockImplementationOnce(() => {
    throw refused();
  });
  held.meanwhile = () => {
    fs.rmSync(root, { recursive: true });
    fs.symlinkSync(away, root, 'junction');
  };
  expect(await writeFile(file, 'second', [root])).toMatchObject({ ok: false });
  expect(fs.readdirSync(away)).toEqual(['kept.txt']);
  expect(fs.readFileSync(join(away, 'kept.txt'), 'utf8')).toBe('theirs');
});

it('saves from another computer over a file that was held open for a moment', async () => {
  const { file, left, save } = fromElsewhere(() => {});
  expect(await save).toMatchObject({ ok: true, hash: hashOf('second') });
  expect(fs.readFileSync(file, 'utf8')).toBe('second');
  expect(left()).toEqual(['kept.txt']);
});

it('does not overwrite what was saved while it waited', async () => {
  const { file, left, save } = fromElsewhere((path) => fs.writeFileSync(path, 'theirs'));
  expect(await save).toMatchObject({ ok: false, conflict: 'changed' });
  expect(fs.readFileSync(file, 'utf8')).toBe('theirs');
  expect(left()).toEqual(['kept.txt']);
});

it('does not save once the permission was removed while it waited', async () => {
  const run = fromElsewhere(() => run.removePermission());
  expect(await run.save).toEqual({ ok: false, error: 'You can no longer save this file.' });
  expect(fs.readFileSync(run.file, 'utf8')).toBe('first');
  expect(run.left()).toEqual(['kept.txt']);
});

it('lists what a save from elsewhere could not clean up', async () => {
  const { file, left, save, removePermission } = fromElsewhere(() => removePermission());
  vi.spyOn(fs.promises, 'rm').mockRejectedValueOnce(refused());
  expect(await save).toMatchObject({ ok: false });
  expect(left()).toHaveLength(2);
  expect((await readDir(dirname(file)))?.map((e) => e.name).sort()).toEqual(left().sort());
});
