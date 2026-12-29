import type { ReadTreeRequest, ReadTreeResult } from '@conduit/workspace/contracts/read-tree';
import type { DirEntryDTO, FileDiffDTO } from '@conduit/workspace/protocol';
import { folderText } from '@conduit/workspace/tree-text';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPrewarm, type ShownSession } from './prewarm';
import { createTreeStore } from './tree-store';
import type { WarmTarget } from './warm-diffs';

beforeEach(() => vi.useFakeTimers());
let end = () => {};
afterEach(() => {
  end();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

const dir = (name: string): DirEntryDTO => ({ name, kind: 'dir' });
const file = (name: string): DirEntryDTO => ({ name, kind: 'file' });
const list = (rel: string, ...entries: DirEntryDTO[]): [string, string] => [
  rel,
  folderText(entries),
];
const part = (folders: [string, string][], walk?: string, left: string[] = []): ReadTreeResult => ({
  ok: true,
  folders,
  left,
  ...(walk && { walk }),
});

function setup({ budget = 1e6 } = {}) {
  const trees = createTreeStore(budget);
  const asks: { request: ReadTreeRequest; answer(result: ReadTreeResult | null): Promise<void> }[] =
    [];
  const readDir = vi.fn();
  const recent = vi.fn((): WarmTarget[] | null => []);
  const diffs: { path: string; answer(doc: FileDiffDTO | null): Promise<void> }[] = [];
  const warmed = vi.fn();
  let hidden = false;
  const warm = createPrewarm({
    trees,
    projectBytes: 5000,
    readDir,
    recent,
    warmed,
    readDiff: ({ path }) =>
      new Promise((resolve) => {
        diffs.push({
          path,
          async answer(doc) {
            resolve(doc);
            await vi.advanceTimersByTimeAsync(0);
          },
        });
      }),
    hidden: () => hidden,
    readTree: (request) =>
      new Promise((resolve) => {
        asks.push({
          request,
          async answer(result) {
            resolve(result);
            await vi.advanceTimersByTimeAsync(0);
          },
        });
      }),
  });
  end = () => {
    warm.dispose();
    trees.list([]);
    // The cache reads the clock once a millisecond.
    vi.advanceTimersByTime(1);
  };
  const session = (id: string, folder = `/${id}`, over: Partial<ShownSession> = {}) => ({
    id,
    folders: [folder],
    live: true,
    ...over,
  });
  /** One session whose tree is warm. */
  async function ready(...folders: [string, string][]) {
    warm.show([session('a')]);
    warm.output('a');
    vi.advanceTimersByTime(300);
    await asks[0].answer(part(folders));
    asks.length = 0;
  }
  return {
    trees,
    asks,
    readDir,
    warm,
    session,
    ready,
    recent,
    diffs,
    warmed,
    hide: (now: boolean) => (hidden = now),
  };
}

it('waits for the terminal, but not for long, and never in the first moment', () => {
  const { warm, session, asks } = setup();
  warm.show([session('a')]);
  warm.output('a');
  vi.advanceTimersByTime(299);
  expect(asks).toHaveLength(0);
  vi.advanceTimersByTime(1);
  expect(asks).toHaveLength(1);
  warm.show([session('silent')]);
  vi.advanceTimersByTime(999);
  expect(asks).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(asks[1].request.path).toBe('/silent');
  warm.show([session('ended', '/ended', { live: false })]);
  vi.advanceTimersByTime(300);
  expect(asks[2].request.path).toBe('/ended');
});

it('fills the tree part by part, the open folders and the way to the open file first', async () => {
  const { warm, session, asks, trees } = setup();
  warm.show([session('a', '/a', { live: false, openFile: '/a/src/ui/x.ts' })]);
  vi.advanceTimersByTime(300);
  expect(asks[0].request).toEqual({ path: '/a', maxBytes: 5000, first: ['src/ui'] });
  await asks[0].answer(part([list('', dir('src'))], 'w1'));
  expect(asks[1].request).toEqual({ path: '/a', walk: 'w1' });
  await asks[1].answer(part([list('src', dir('ui'), file('a.ts'))]));
  expect(trees.entries('/a', '/a/src')).toEqual([dir('ui'), file('a.ts')]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asks).toHaveLength(2);
});

it('sends one request at a time, for the focused session first and once for a shared folder', async () => {
  const { warm, session, asks } = setup();
  warm.show([
    session('b', '/b', { live: false }),
    session('a', '/a', { live: false }),
    session('c', '/a', { live: false }),
  ]);
  vi.advanceTimersByTime(300);
  expect(asks.map((a) => a.request.path)).toEqual(['/b']);
  await asks[0].answer(part([list('')]));
  await asks[1].answer(part([list('')]));
  expect(asks.map((a) => a.request.path)).toEqual(['/b', '/a']);
});

it('sends nothing while a person waits, and goes on after a lost answer', async () => {
  const { warm, session, asks } = setup();
  warm.show([session('a', '/a', { live: false })]);
  warm.asked('q');
  vi.advanceTimersByTime(5000);
  expect(asks).toHaveLength(0);
  warm.answered('q');
  expect(asks).toHaveLength(1);
  // Due long before the lost answer is given up.
  warm.fsChanged(['/a']);
  warm.asked('lost');
  await asks[0].answer(part([list('', dir('x'))], 'w'));
  expect(asks).toHaveLength(1);
  vi.advanceTimersByTime(30_000);
  expect(asks).toHaveLength(2);
});

it('stops in a hidden window and goes on when it shows again', () => {
  const { warm, session, asks, hide } = setup();
  hide(true);
  warm.show([session('a', '/a', { live: false })]);
  vi.advanceTimersByTime(5000);
  expect(asks).toHaveLength(0);
  hide(false);
  warm.pump();
  expect(asks).toHaveLength(1);
});

it('ignores what comes after the session left, and lists the tree again when it is back', async () => {
  const { warm, session, asks, trees } = setup();
  const a = session('a', '/a', { live: false });
  warm.show([a]);
  vi.advanceTimersByTime(300);
  warm.show([]);
  warm.show([a]);
  vi.advanceTimersByTime(300);
  expect(asks).toHaveLength(2);
  await asks[0].answer(part([list('', file('old'))], 'w'));
  expect(trees.entries('/a', '/a')).toBeUndefined();
  await asks[1].answer(part([list('', file('new'))]));
  expect(trees.entries('/a', '/a')).toEqual([file('new')]);
  expect(asks).toHaveLength(2);
});

it('drops an answer that comes after access was taken away', async () => {
  const { warm, session, asks, trees } = setup();
  const release = trees.hold('/a');
  warm.show([session('a', '/a', { live: false })]);
  vi.advanceTimersByTime(300);
  warm.lost((id) => id === 'a');
  await asks[0].answer(part([list('', file('secret'))], 'w'));
  expect(trees.entries('/a', '/a')).toBeUndefined();
  expect(asks).toHaveLength(1);
  release();
});

it('gives up quietly when there is no answer', async () => {
  const { warm, session, asks } = setup();
  warm.show([session('a', '/a', { live: false })]);
  vi.advanceTimersByTime(300);
  await asks[0].answer(null);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asks).toHaveLength(1);
});

it('goes on when the machine is back, and lists again what may have changed meanwhile', async () => {
  const { warm, session, asks, trees } = setup();
  const back = () => warm.back((root) => root === '/a');
  warm.show([session('a')]);
  vi.advanceTimersByTime(1000);
  await asks[0].answer(null);
  back();
  await asks[1].answer(part([list('', file('old'))]));
  back();
  vi.advanceTimersByTime(2000);
  await asks[2].answer(part([list('', file('new'))]));
  expect(trees.entries('/a', '/a')).toEqual([file('new')]);
  expect(asks).toHaveLength(3);
});

it('reads changed folders it knows again, at the latest in 700 ms, also while a person waits', async () => {
  const { warm, ready, asks, trees } = setup();
  await ready(list('', dir('src')), list('src', file('a.ts')));
  warm.asked('q');
  warm.fsChanged(['/a'], ['/a/src', '/a/unknown', '/elsewhere']);
  vi.advanceTimersByTime(249);
  expect(asks).toHaveLength(0);
  vi.advanceTimersByTime(1);
  expect(asks[0].request).toEqual({ path: '/a', maxBytes: 5000, first: ['src'], only: true });
  await asks[0].answer(part([list('src', file('a.ts'), file('b.ts'))]));
  expect(trees.entries('/a', '/a/src')).toHaveLength(2);
  for (let i = 0; i < 7; i++) {
    warm.fsChanged(['/a'], ['/a/src']);
    vi.advanceTimersByTime(100);
  }
  expect(asks).toHaveLength(2);
});

it('never takes a new file away again with a list that was asked for before it', async () => {
  const { warm, ready, asks, trees } = setup();
  await ready(list('', file('a.txt')));
  const seen: number[] = [];
  trees.subscribe('/a', () => seen.push(trees.nodes('/a').length));
  warm.fsChanged(['/a'], ['/a']);
  vi.advanceTimersByTime(250);
  trees.set('/a', '/a', [file('a.txt'), file('made.txt')]);
  await asks[0].answer(part([list('', file('a.txt'))]));
  expect(seen).toEqual([2]);
  // Which of the two is the older one nobody can tell, so it is read once more.
  await vi.advanceTimersByTimeAsync(250);
  expect(asks[1].request).toMatchObject({ first: [''], only: true });
  await asks[1].answer(part([list('', file('a.txt'), file('b.txt'), file('made.txt'))]));
  expect(seen).toEqual([2, 3]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(asks).toHaveLength(2);
});

it('does not read again when both lists say the same', async () => {
  const { warm, ready, asks, trees } = setup();
  await ready(list('', file('a.txt')));
  warm.fsChanged(['/a'], ['/a']);
  vi.advanceTimersByTime(250);
  trees.set('/a', '/a', [file('b.txt')]);
  await asks[0].answer(part([list('', file('b.txt'))]));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(asks).toHaveLength(1);
});

it('looks into a new folder, and below one opened beyond the budget', async () => {
  const { warm, ready, asks, trees } = setup();
  await ready(list('', dir('src'), dir('deep')), list('src'));
  warm.fsChanged(['/a'], ['/a/src']);
  vi.advanceTimersByTime(250);
  await asks[0].answer(part([list('src', dir('made'))]));
  expect(asks[1].request).toMatchObject({ path: '/a/src/made' });
  await asks[1].answer(part([list('', file('in.ts'))]));
  expect(trees.entries('/a', '/a/src/made')).toEqual([file('in.ts')]);
  trees.expand('/a', '/a/deep');
  expect(asks[2].request).toMatchObject({ path: '/a/deep' });
  await asks[2].answer(part([list('', dir('er'))], 'w'));
  expect(asks[3].request).toEqual({ path: '/a/deep', walk: 'w' });
  await asks[3].answer(part([list('er', file('x'))]));
  expect(trees.entries('/a', '/a/deep/er')).toEqual([file('x')]);
  trees.collapse('/a', '/a/deep');
  trees.expand('/a', '/a/deep');
  expect(asks).toHaveLength(4);
});

it('lists everything again once things are quiet when the watch lost track', async () => {
  const { warm, ready, asks, trees } = setup();
  await ready(list('', dir('src'), dir('gone')), list('src'), list('gone', file('x')));
  warm.fsChanged(['/other']);
  for (let i = 0; i < 9; i++) {
    warm.fsChanged(['/a']);
    vi.advanceTimersByTime(1000);
  }
  expect(asks).toHaveLength(0);
  vi.advanceTimersByTime(1000);
  expect(asks).toHaveLength(1);
  await asks[0].answer(part([list('', dir('src'), dir('gone'))], undefined, ['src']));
  // Neither what it left out nor what it didn't reach is kept as if it were current.
  expect(trees.entries('/a', '/a/src')).toBeUndefined();
  expect(trees.entries('/a', '/a/gone')).toBeUndefined();
});

it('never lets an older part of a walk replace what was read since', async () => {
  const { warm, session, asks, trees } = setup();
  warm.show([session('a', '/a', { live: false })]);
  vi.advanceTimersByTime(300);
  await asks[0].answer(part([list('', dir('src'))], 'w'));
  trees.set('/a', '/a/src', [file('new')]);
  await asks[1].answer(part([list('src', file('old'))]));
  expect(trees.entries('/a', '/a/src')).toEqual([file('new')]);
});

it('asks for nothing more once what is on screen fills the budget', async () => {
  const { warm, session, asks } = setup({ budget: 300 });
  warm.show([session('a', '/a', { live: false })]);
  vi.advanceTimersByTime(300);
  await asks[0].answer(part([list('', dir('a'.repeat(200)))], 'w'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asks).toHaveLength(1);
});

it('reads an open folder too wide for any answer the way a click does', async () => {
  const { warm, ready, asks, readDir, trees } = setup();
  await ready(list('', dir('wide')), list('wide'));
  trees.expand('/a', '/a/wide');
  warm.fsChanged(['/a'], ['/a/wide']);
  vi.advanceTimersByTime(250);
  await asks[0].answer(part([], undefined, ['wide']));
  expect(readDir).toHaveBeenCalledWith('/a/wide');
});

it('holds nothing after 100 sessions came and went', async () => {
  const { warm, session, asks, trees } = setup();
  for (let i = 0; i < 100; i++) {
    warm.show([session(`s${i}`, `/s${i}`, { live: false })]);
    vi.advanceTimersByTime(300);
    await asks[i].answer(part([list('', file('x'))]));
  }
  warm.show([]);
  trees.list([]);
  expect([trees.roots(), trees.bytes()]).toEqual([[], 0]);
});

const target = (path: string): WarmTarget => ({
  path,
  auto: true,
  root: '/a',
  change: { path, staged: false, mtime: 1 },
});
const doc = (path: string): FileDiffDTO => ({ path, head: 'a', work: 'b', binary: false });

it('reads the recent diffs one by one after the tree, chosen once each time it is opened', async () => {
  const { warm, session, asks, recent, diffs, warmed } = setup();
  recent.mockReturnValueOnce(null).mockImplementation(() => [target('/a/1'), target('/a/2')]);
  const a = session('a', '/a', { live: false });
  warm.show([a]);
  vi.advanceTimersByTime(300);
  expect(recent).not.toHaveBeenCalled();
  await asks[0].answer(part([list('')]));
  expect(diffs).toHaveLength(0);
  warm.pump();
  expect(diffs.map((one) => one.path)).toEqual(['/a/1']);
  warm.asked('q');
  await diffs[0].answer(doc('/a/1'));
  expect(warmed).toHaveBeenCalledWith('a', target('/a/1'), doc('/a/1'));
  expect(diffs).toHaveLength(1);
  warm.answered('q');
  await diffs[1].answer(null);
  warm.show([a]);
  warm.pump();
  expect([diffs.length, warmed.mock.calls.length]).toEqual([2, 1]);
  warm.show([]);
  warm.show([a]);
  vi.advanceTimersByTime(300);
  await asks[1].answer(part([list('')]));
  expect(diffs).toHaveLength(3);
});

it('asks a machine for no diff when it gave no tree, and drops one whose session left', async () => {
  const { warm, session, asks, recent, diffs, warmed } = setup();
  recent.mockReturnValue([target('/a/1')]);
  warm.show([session('old', '/old', { live: false })]);
  vi.advanceTimersByTime(300);
  await asks[0].answer(null);
  expect(diffs).toHaveLength(0);
  warm.show([session('a', '/a', { live: false })]);
  vi.advanceTimersByTime(300);
  await asks[1].answer(part([list('')]));
  expect(diffs).toHaveLength(1);
  warm.lost(() => true);
  await diffs[0].answer(doc('/a/1'));
  expect(warmed).not.toHaveBeenCalled();
});
