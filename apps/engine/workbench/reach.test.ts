import {
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { STAGED_PREFIX } from '@conduit/workspace/network/fs-deny';
import { beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { localReach, remoteReach, secretsOf } from './reach';

/** Runs once a file is open and not yet compared with what has its name. */
const replaced = vi.hoisted(() => vi.fn());
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const open: typeof real.open = async (...args) => {
    const file = await real.open(...args);
    replaced();
    return file;
  };
  return { ...real, open };
});

let base: string;
let root: string;
let profile: string;
const at = (...parts: string[]) => path.join(root, ...parts);
beforeEach(() => {
  base = realpathSync.native(testTempDir('conduit-reach-'));
  [root, profile] = [path.join(base, 'root'), path.join(base, 'profile')];
  for (const dir of [root, profile, path.join(base, 'other'), path.join(root, '.ssh')])
    mkdirSync(dir);
  for (const file of ['root/a.ts', 'root/.env', 'root/.ssh/key', 'other/b.ts', 'profile/secret'])
    writeFileSync(path.join(base, file), 'x');
  symlinkSync(path.join(base, 'other'), at('out'), 'junction');
  symlinkSync(at('.ssh'), at('harmless'), 'junction');
  mkdirSync(at('docs'));
  symlinkSync(at('docs'), at('.codex'), 'junction');
});
const other = () =>
  remoteReach({ roots: () => [root], files: 'filtered', isSecret: secretsOf(profile) });
const owner = () =>
  remoteReach({ roots: () => [root], files: 'owner', isSecret: secretsOf(profile) });

it('gives this computer every file, and a document only pictures of its projects', async () => {
  const reach = localReach(() => [root]);
  expect(await reach.opens(path.join(base, 'other', 'b.ts'))).toBe(true);
  expect(reach.lists(at('.env'))).toBe(true);
  expect(await reach.embeds(at('a.png'))).toBe(true);
  expect(await reach.embeds(path.join(base, 'other', 'b.png'))).toBe(false);
  // Kept from before: the person put that link in their own project.
  expect(await reach.embeds(at('out', 'b.png'))).toBe(true);
});

it('gives another person the files of the project and not its secrets', async () => {
  expect(await other().opens(at('a.ts'))).toBe(true);
  expect(await other().opens(at('new', 'file.ts'))).toBe(true);
  // `.codex` leads to an ordinary folder. Its name alone is enough: the link can change after the check.
  for (const secret of [at('.env'), at('.ssh', 'key'), at('.git', 'config'), at('.codex', 'a')]) {
    expect(await other().opens(secret)).toBe(false);
    expect(other().lists(secret)).toBe(false);
  }
});

it('stops another person at a link that leaves the project or leads to a secret', async () => {
  expect(await other().opens(at('out', 'b.ts'))).toBe(false);
  expect(await other().opens(at('harmless', 'key'))).toBe(false);
  expect(await other().embeds(at('out', 'b.png'))).toBe(false);
});

it("never opens this engine's own folder to another person, even inside a project", async () => {
  const all = remoteReach({
    roots: () => [base],
    files: 'filtered',
    isSecret: secretsOf(profile),
  });
  expect(await all.opens(path.join(base, 'other', 'b.ts'))).toBe(true);
  expect(await all.opens(path.join(profile, 'secret'))).toBe(false);
});

it("knows this engine's folder by its real path when it was given a link to it", async () => {
  const alias = path.join(base, 'alias');
  symlinkSync(profile, alias, 'junction');
  const all = remoteReach({ roots: () => [base], files: 'filtered', isSecret: secretsOf(alias) });
  expect(await all.opens(path.join(profile, 'secret'))).toBe(false);
  expect(await all.opens(path.join(alias, 'secret'))).toBe(false);
});

it("lets the owner's own client follow their links and read their secrets, inside the projects", async () => {
  expect(await owner().opens(at('.env'))).toBe(true);
  expect(await owner().opens(at('out', 'b.ts'))).toBe(true);
  expect(await owner().opens(path.join(base, 'other', 'b.ts'))).toBe(false);
  // A document asks for its pictures by itself, whoever reads it.
  expect(await owner().embeds(at('out', 'b.png'))).toBe(false);
});

it('asks for the projects each time: a session can end', async () => {
  let roots = [root];
  const reach = remoteReach({
    roots: () => roots,
    files: 'filtered',
    isSecret: secretsOf(profile),
  });
  expect(await reach.opens(at('a.ts'))).toBe(true);
  roots = [];
  expect(await reach.opens(at('a.ts'))).toBe(false);
});

it('takes no folder with a link of a secret name, wherever it leads', async () => {
  mkdirSync(at('app'));
  symlinkSync(at('docs'), at('app', '.codex'), 'junction');
  expect(await other().takes(at('app'), 100)).toBe('no');
  expect(await owner().takes(at('app'), 100)).toBe('yes');
});

it('judges a folder that was set aside by the name it had', async () => {
  mkdirSync(at('aside'));
  writeFileSync(at('aside', 'config.json'), 'x');
  expect(await other().takes(at('aside'), 100)).toBe('yes');
  expect(await other().takes(at('.docker'), 100, at('aside'))).toBe('no');
});

it('shows nobody else an item on its way to a new name', async () => {
  const staged = at(`${STAGED_PREFIX}1`);
  expect(other().lists(staged)).toBe(false);
  expect(await other().opens(path.join(staged, 'config.json'))).toBe(false);
});

it('says the same about many files at once as about each, and asks for the folders once', async () => {
  mkdirSync(at('many'));
  const names = Array.from({ length: 300 }, (_, i) => at('many', `${i}.ts`));
  for (const file of names) writeFileSync(file, '');
  writeFileSync(at('many', '.env'), '');
  symlinkSync(at('many', '.env'), at('many', 'harmless.ts'));
  symlinkSync(path.dirname(root), at('many', 'out'), 'junction');
  const asked = [
    ...names,
    at('many', '.env'),
    at('many', 'harmless.ts'),
    at('many', 'gone.ts'),
    at('many', 'out', 'x.ts'),
    at('many', 'out', 'y.ts'),
    at('nowhere', 'a.ts'),
    at('nowhere', 'b.ts'),
    path.join(path.dirname(root), 'outside.ts'),
  ];
  for (const files of ['filtered', 'owner'] as const) {
    const roots = vi.fn(() => [root]);
    const reach = remoteReach({ roots, files, isSecret: secretsOf(at('profile')) });
    const all = await reach.opensAll(asked);
    expect(roots.mock.calls.length).toBeLessThan(5);
    const each = await Promise.all(asked.map(reach.opens));
    expect(all).toEqual(asked.filter((_, i) => each[i]));
    expect(all.length).toBeGreaterThan(300);
  }
});

it('reads a file that is saved again and again, and never one that a link leads to instead', async () => {
  let saves = 0;
  const save = () => {
    writeFileSync(at('temp'), `${++saves}`);
    renameSync(at('temp'), at('a.ts'));
  };
  // Replaced twice between the opening and the look at what was opened.
  replaced.mockImplementationOnce(save).mockImplementationOnce(save);
  const file = await other().open(at('a.ts'), 'person');
  expect(await file.readFile('utf8')).toBe('2');
  await file.close();
  replaced.mockImplementation(save);
  await expect(other().open(at('a.ts'), 'person')).rejects.toThrow();
  expect(replaced.mock.calls.length).toBeLessThan(10);
  replaced.mockReset().mockImplementationOnce(() => {
    rmSync(at('a.ts'));
    symlinkSync(path.join(base, 'other', 'b.ts'), at('a.ts'));
  });
  await expect(other().open(at('a.ts'), 'person')).rejects.toThrow('You do not have access');
});

it('shows nothing of a folder that was changed for a link while it was read', async () => {
  const read = vi.fn(async (folder: string) => readdirSync(folder));
  expect(await other().reads(at('docs'), read)).toEqual([]);
  expect(await other().reads(at('out'), read)).toBeNull();
  expect(read).toHaveBeenCalledOnce();
  read.mockImplementationOnce(async (folder) => {
    rmSync(at('docs'), { recursive: true });
    symlinkSync(path.join(base, 'other'), at('docs'), 'junction');
    return readdirSync(folder);
  });
  expect(await other().reads(at('docs'), read)).toBeNull();
  expect(await localReach(() => []).reads(at('out'), read)).toEqual(['b.ts']);
});
