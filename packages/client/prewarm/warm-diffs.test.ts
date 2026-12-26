import type { ChangeDTO, FileDiffDTO, RepoSnapshot } from '@conduit/workspace/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createWarmDiffs, recentDiffs, type WarmTarget } from './warm-diffs';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const change = (path: string, mtime?: number, over: Partial<ChangeDTO> = {}): ChangeDTO => ({
  path,
  added: 0,
  removed: 0,
  kind: 'M',
  staged: false,
  mtime,
  ...over,
});
const repo = (...changes: ChangeDTO[]): RepoSnapshot => ({ changes, lines: false, refreshedAt: 0 });
const target = (path: string, mtime = 1): WarmTarget => ({
  path: `/r/${path}`,
  diffScope: 'unstaged',
  auto: true,
  root: '/r',
  change: change(path, mtime),
});
const doc = (size = 1, over: Partial<FileDiffDTO> = {}): FileDiffDTO => ({
  path: '',
  head: '',
  work: 'x'.repeat(size),
  binary: false,
  ...over,
});

it('takes the five newest files with text, each once, over all repositories', () => {
  const found = recentDiffs({
    '/r': repo(
      change('1', 1),
      change('6', 6),
      change('both', 9, { staged: true }),
      change('both', 9),
      change('gone', undefined, { kind: 'D' }),
      change('conflict', 20, { conflicted: true }),
      change('a.PNG', 21),
      change('2', 2),
      change('3', 3),
    ),
    '/s': repo(change('8', 8, { staged: true })),
  });
  expect(found?.map((t) => [t.path, t.diffScope])).toEqual([
    ['/r/both', 'unstaged'],
    ['/s/8', 'staged'],
    ['/r/6', 'unstaged'],
    ['/r/3', 'unstaged'],
    ['/r/2', 'unstaged'],
  ]);
});

it('waits for a list that is current', () => {
  expect(recentDiffs(undefined)).toBeNull();
  expect(recentDiffs({ '/r': { ...repo(change('1', 1)), stale: true } })).toBeNull();
  expect(recentDiffs({ '/r': repo() })).toEqual([]);
});

it('keeps what a click can show, within its budget', () => {
  const diffs = createWarmDiffs(10_000);
  expect(diffs.set('a', target('error'), doc(1, { error: 'no' }))).toBe(false);
  expect(diffs.set('a', target('large'), doc(1, { oversize: { bytes: 9 } }))).toBe(false);
  for (let i = 0; i < 10; i++) {
    diffs.set('a', target(`${i}`), doc(1000));
    expect(diffs.bytes()).toBeLessThanOrEqual(10_000);
  }
  expect(diffs.get(target('9'))?.work).toHaveLength(1000);
  expect(diffs.get(target('0'))).toBeUndefined();
});

it('drops one whose file was written or is no longer changed', () => {
  const diffs = createWarmDiffs();
  for (const name of ['same', 'written', 'clean']) diffs.set('a', target(name), doc());
  diffs.changed({ '/other': repo() });
  expect(diffs.count()).toBe(3);
  diffs.changed({ '/r': repo(change('same', 1), change('written', 2)) });
  expect(diffs.count()).toBe(1);
  expect(diffs.has('a', target('same'))).toBe(true);
  expect(diffs.has('a', target('same', 2))).toBe(false);
  diffs.changed({ '/r': { removed: true } });
  expect(diffs.count()).toBe(0);
});

it('keeps them for ten minutes off screen, and for as long as one session is there', () => {
  const diffs = createWarmDiffs();
  diffs.show(['a', 'b']);
  diffs.set('a', target('shared'), doc());
  diffs.set('b', target('shared'), doc());
  diffs.set('a', target('own'), doc());
  diffs.show(['b']);
  vi.advanceTimersByTime(9 * 60_000);
  diffs.show(['a', 'b']);
  vi.advanceTimersByTime(20 * 60_000);
  expect(diffs.count()).toBe(2);
  diffs.show(['b']);
  vi.advanceTimersByTime(10 * 60_000);
  expect(diffs.count()).toBe(1);
  diffs.list([]);
  expect([diffs.count(), diffs.bytes()]).toEqual([0, 0]);
});

it('holds nothing after 100 sessions came and went', () => {
  const diffs = createWarmDiffs();
  for (let i = 0; i < 100; i++) {
    diffs.list([`s${i}`]);
    diffs.show([`s${i}`]);
    diffs.set(`s${i}`, target(`${i}`), doc(100));
  }
  diffs.show([]);
  diffs.list([]);
  expect([diffs.count(), diffs.bytes(), vi.getTimerCount()]).toEqual([0, 0, 0]);
});

it('erases what access was taken from', () => {
  const diffs = createWarmDiffs();
  diffs.set('a', target('x'), doc());
  diffs.erase((path) => path.startsWith('/r'));
  expect(diffs.count()).toBe(0);
});
