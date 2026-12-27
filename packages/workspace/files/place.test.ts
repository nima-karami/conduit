import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { LINK_KINDS, linkedProject } from '../../../test/helpers/link-kinds';
import { testTempDir } from '../../../test/helpers/temp-roots';
import {
  type Answer,
  type Ask,
  entryPlaceOf,
  findEntryPlace,
  findPlace,
  findPlaces,
  placeOf,
  placesOf,
  samePlace,
  steps,
} from './place';

const windows = process.platform === 'win32';
afterEach(() => vi.restoreAllMocks());

function setup() {
  const base = fs.realpathSync.native(testTempDir('place-'));
  const at = (...parts: string[]) => path.join(base, ...parts);
  for (const dir of ['project/dir/deeper', 'away/dir']) fs.mkdirSync(at(dir), { recursive: true });
  for (const file of ['project/file', 'project/dir/file', 'away/file', 'away/dir/file'])
    fs.writeFileSync(at(file), 'text');
  const link = (to: string, name: string, type: 'file' | 'junction' = 'junction') =>
    fs.symlinkSync(to, at('project', name), type);
  return { at, link };
}

/** Both ways to ask have to agree. */
async function place(target: string) {
  const found = placeOf(target);
  expect(await findPlace(target)).toBe(found);
  return found;
}

it('names what is there, and what is missing by its folder', async () => {
  const { at } = setup();
  for (const name of ['file', 'dir', 'dir/file', 'gone', 'gone/deeper/still', 'file/below'])
    expect(await place(at('project', name))).toBe(at('project', name));
  expect(await place(at('project', 'dir/../file'))).toBe(at('project/file'));
  expect(await place(path.parse(at()).root)).toBe(path.parse(at()).root);
});

it('names what a link leads to, and the link itself by its folder', async () => {
  const { at, link } = setup();
  link(at('project/dir'), 'near');
  link(at('away'), 'far');
  link(at('project'), 'self');
  for (const [name, real] of [
    ['near', 'project/dir'],
    ['near/file', 'project/dir/file'],
    ['near/gone/deeper', 'project/dir/gone/deeper'],
    ['far', 'away'],
    ['far/dir/file', 'away/dir/file'],
    ['far/gone', 'away/gone'],
    ['self/self/far/gone', 'away/gone'],
  ])
    expect(await place(at('project', name))).toBe(at(real));
  expect(entryPlaceOf(at('project/far'))).toBe(at('project/far'));
  expect(await findEntryPlace(at('project/far'))).toBe(at('project/far'));
  expect(entryPlaceOf(at('project/self/far'))).toBe(at('project/far'));
  expect(entryPlaceOf(at('project/far/file'))).toBe(at('away/file'));
  expect(samePlace(at('project/near'), at('project/dir'))).toBe(true);
});

it('has no place for a link that leads nowhere, and still one for the link itself', async () => {
  const { at, link } = setup();
  link(at('project/later'), 'inward');
  link(at('away/later'), 'outward');
  link(at('project/loop'), 'loop');
  link(at('project/outward'), 'twice');
  for (const name of ['inward', 'outward', 'loop', 'twice']) {
    for (const below of ['', 'gone', 'gone/deeper'])
      expect(await place(at('project', name, below)), `${name}/${below}`).toBeNull();
    expect(entryPlaceOf(at('project', name))).toBe(at('project', name));
    expect(entryPlaceOf(at('project', name, 'gone'))).toBeNull();
    expect(samePlace(at('project', name), at('project', name))).toBe(false);
  }
  expect(placesOf([at('project/loop'), at('away')])).toEqual([at('away')]);
  expect(await findPlaces([at('project/loop'), at('away')])).toEqual([at('away')]);
});

it.skipIf(windows)(
  'has no place for a chain that is too long, or a name nothing can have',
  async () => {
    const { at, link } = setup();
    link(at('away'), 'step0');
    for (let n = 1; n <= 70; n++) link(`step${n - 1}`, `step${n}`);
    expect(await place(at('project/step2/file'))).toBe(at('away/file'));
    expect(await place(at('project/step70/file'))).toBeNull();
    expect(await place(at('project', 'n'.repeat(255)))).toBe(at('project', 'n'.repeat(255)));
    expect(await place(at('project', 'n'.repeat(256)))).toBeNull();
  },
);

it.each(LINK_KINDS)('places what $name leads to', async (kind) => {
  const { at, away } = linkedProject(kind);
  const folder = { inside: at('dir'), outside: away, unknown: null, nowhere: null }[kind.leads];
  const below = kind.to === 'folder' ? ['', 'file', 'gone', 'gone/deeper'] : [];
  for (const name of below)
    expect(await place(at('link', name)), name).toBe(folder && path.join(folder, name));
  if (kind.to === 'file') expect(await place(at('link'))).toBe(folder && path.join(folder, 'file'));
  expect(entryPlaceOf(at('link'))).toBe(at('link'));
  expect(await place(at('own'))).toBe(at('own'));
});

it('asks again about a file that is being replaced', async () => {
  const { at } = setup();
  const gone = () => {
    throw Object.assign(new Error('gone'), { code: 'ENOENT' });
  };
  const sync = vi.spyOn(fs.realpathSync, 'native').mockImplementationOnce(gone);
  expect(placeOf(at('project/file'))).toBe(at('project/file'));
  expect(sync).toHaveBeenCalledTimes(2);
  const later = vi.spyOn(fs.promises, 'realpath').mockImplementationOnce(async () => gone());
  expect(await findPlace(at('project/file'))).toBe(at('project/file'));
  expect(later).toHaveBeenCalledTimes(2);
});

it.each(['EACCES', 'EIO', 'EPERM', 'UNKNOWN'])('never guesses after %s', async (code) => {
  const { at } = setup();
  const fail = () => {
    throw Object.assign(new Error(code), { code });
  };
  vi.spyOn(fs.realpathSync, 'native').mockImplementation(fail);
  vi.spyOn(fs.promises, 'realpath').mockImplementation(async () => fail());
  expect(await place(at('project/file'))).toBeNull();
});

/** Simulated: a Windows drive that answers `code` to every question for a real place. */
function drive(code: string | { root: string; below: string }) {
  const [root, below] = typeof code === 'string' ? [code, code] : [code.root, code.below];
  const kind = (name: string, is: 'file' | 'dir' | 'other') => ({
    name,
    isFile: () => is === 'file',
    isDirectory: () => is === 'dir',
  });
  const folders: Record<string, ReturnType<typeof kind>[]> = {
    'R:\\': [kind('Work', 'dir'), kind('link', 'other')],
    'R:\\Work': [kind('.env', 'file'), kind('Program Files', 'dir'), kind('leads', 'other')],
    'R:\\Work\\Program Files': [kind('a.txt', 'file')],
  };
  const there = new Set(
    Object.entries(folders).flatMap(([f, all]) => [
      f,
      ...all.map((e) => path.win32.join(f, e.name)),
    ]),
  );
  // Windows also finds a file by its short name and with a dot at the end.
  for (const other of ['R:\\Work\\ENV~1', 'R:\\Work\\.env.', 'R:\\link\\a.txt']) there.add(other);
  const has = (of: string) => [...there].some((one) => one.toLowerCase() === of.toLowerCase());
  const answer = ({ ask, of }: Ask): Answer => {
    if (ask === 'list')
      return (
        Object.entries(folders).find(([f]) => f.toLowerCase() === of.toLowerCase())?.[1] ?? {
          code: 'ENOENT',
        }
      );
    if (!has(of)) return { code: 'ENOENT' };
    return ask === 'isLink' ? false : { code: of.toUpperCase() === 'R:\\' ? root : below };
  };
  return (target: string) => {
    const asking = steps(target, path.win32);
    let step = asking.next();
    while (!step.done) step = asking.next(answer(step.value));
    return step.value;
  };
}

it.each([
  ['R:\\Work', 'R:\\Work'],
  ['R:\\', 'R:\\'],
  ['r:\\work\\PROGRAM files\\A.txt', 'r:\\Work\\Program Files\\a.txt'],
  ['R:\\Work\\new\\deeper', 'R:\\Work\\new\\deeper'],
  ['R:\\Work\\leads', null],
  ['R:\\link\\a.txt', null],
  ['R:\\link\\new', null],
  ['R:\\Work\\ENV~1', null],
  ['R:\\Work\\.env.', null],
])('simulated: on a Windows drive without names, %s is at %s', (target, expected) => {
  const placed = drive('EISDIR')(target);
  expect(placed?.toLowerCase()).toBe(expected?.toLowerCase());
});

it.each(['EACCES', 'EPERM', 'ENOENT', 'ETIMEDOUT', 'UNKNOWN', 'EIO'])(
  'simulated: a Windows drive that answers %s is no drive without names',
  (code) => {
    expect(drive(code)('R:\\Work')).toBeNull();
    expect(drive({ root: code, below: 'EISDIR' })('R:\\Work')).toBeNull();
  },
);

it('has no such exception anywhere else', async () => {
  const { at } = setup();
  const asking = steps(at('project'), path.posix);
  asking.next();
  expect(asking.next({ code: 'EISDIR' })).toEqual({ done: true, value: null });
});
