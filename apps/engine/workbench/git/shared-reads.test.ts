import { beforeEach, expect, it, vi } from 'vitest';
import type { PinnedRepo } from '../../network/remote-operations/git-neutral';
import type * as repositories from './repository';
import type { WindowScope } from './scope';
import { createSharedReads, type Reader } from './shared-reads';

/** The folders whose people may read the repository as it is now. */
let allowed: Set<string>;
vi.mock('./repository', () => ({
  readRepository: vi.fn(
    async (
      d: WindowScope,
      top: string,
      read: () => Promise<unknown>,
      located: (repo: PinnedRepo) => void,
    ) => {
      if (!d.roots().some((root) => allowed.has(root))) throw Error('No access');
      located({ top, gitDir: '', commonDir: '' });
      return read();
    },
  ) as unknown as typeof repositories.readRepository,
}));
vi.mock('../../network/remote-operations/git-guard', () => ({
  ownGitDirs: vi.fn(async (_: PinnedRepo, roots: string[]) => roots.some((r) => allowed.has(r))),
}));

type Read = { ok: boolean; text: string };
const reader = (folder: string): Reader => ({
  scope: { owner: false, roots: () => [folder], allow: () => true, emit() {} },
  may: () => true,
});
const [mine, ben] = [reader('/all'), reader('/shared')];
const failed = (read: Read) => !read.ok;
const good: Read = { ok: true, text: 'good' };
const bad: Read = { ok: false, text: 'bad' };
let readers: Reader[];
beforeEach(() => {
  allowed = new Set(['/all', '/shared']);
  readers = [mine, ben];
});

it.each(['info', 'changes'] as const)(
  'after a failure, leaves the last good %s to those who were allowed to have it',
  async (kind) => {
    const reads = createSharedReads(() => readers);
    const gave = () => [mine, ben].map((one) => reads.gave('/r', kind, one));
    allowed = new Set(['/all']);
    await reads.run('/r', kind, async () => good, failed);
    expect(gave()).toEqual([true, false]);
    allowed = new Set(['/all', '/shared']);
    for (let i = 0; i < 2; i++) {
      expect(await reads.run('/r', kind, async () => bad, failed)).toBe(bad);
      expect(gave()).toEqual([true, false]);
    }
    await reads.run('/r', kind, async () => good, failed);
    expect(gave()).toEqual([true, true]);
    await reads.run('/r', kind, async () => bad, failed);
    expect(gave()).toEqual([true, true]);
  },
);

it('tells everyone of a failure when nothing was read before', async () => {
  const reads = createSharedReads(() => readers);
  await reads.run('/r', 'changes', async () => bad, failed);
  expect([mine, ben].map((one) => reads.gave('/r', 'changes', one))).toEqual([true, true]);
});

it('goes on with the next when a read fails for the first, and gives both what the next one read', async () => {
  const reads = createSharedReads(() => readers);
  const results = [bad, good];
  expect(await reads.run('/r', 'changes', async () => results.shift() ?? bad, failed)).toBe(good);
  expect([mine, ben].map((one) => reads.gave('/r', 'changes', one))).toEqual([true, true]);
});

it('gives nothing to someone who could read the repository only once the read was over', async () => {
  const reads = createSharedReads(() => readers);
  allowed = new Set(['/all']);
  const read = async () => {
    allowed = new Set(['/all', '/shared']);
    return good;
  };
  await reads.run('/r', 'changes', read, failed);
  expect([mine, ben].map((one) => reads.gave('/r', 'changes', one))).toEqual([true, false]);
});

it('gives nothing to someone who could read the repository only until the read began', async () => {
  const reads = createSharedReads(() => readers);
  const read = async () => {
    allowed = new Set(['/all']);
    return good;
  };
  await reads.run('/r', 'changes', read, failed);
  expect([mine, ben].map((one) => reads.gave('/r', 'changes', one))).toEqual([true, false]);
});
