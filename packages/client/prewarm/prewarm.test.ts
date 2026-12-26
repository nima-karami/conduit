import type { ReadTreeRequest, ReadTreeResult } from '@conduit/workspace/contracts/read-tree';
import type { DirEntryDTO } from '@conduit/workspace/protocol';
import { folderText } from '@conduit/workspace/tree-text';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPrewarm, type ShownSession } from './prewarm';
import { createTreeStore } from './tree-store';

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
  let hidden = false;
  const warm = createPrewarm({
    trees,
    projectBytes: 5000,
    readDir,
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
  async function warmed(...folders: [string, string][]) {
    warm.show([session('a')]);
    warm.output('a');
    vi.advanceTimersByTime(300);
    await asks[0].answer(part(folders));
    asks.length = 0;
  }
  return { trees, asks, readDir, warm, session, warmed, hide: (now: boolean) => (hidden = now) };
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
  warm.lost('a');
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

it('reads changed folders it knows again, at the latest in 700 ms, also while a person waits', async () => {
  const { warm, warmed, asks, trees } = setup();
  await warmed(list('', dir('src')), list('src', file('a.ts')));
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

it('looks into a new folder, and below one opened beyond the budget', async () => {
  const { warm, warmed, asks, trees } = setup();
  await warmed(list('', dir('src'), dir('deep')), list('src'));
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
  const { warm, warmed, asks, trees } = setup();
  await warmed(list('', dir('src'), dir('gone')), list('src'), list('gone', file('x')));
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
  const { warm, warmed, asks, readDir, trees } = setup();
  await warmed(list('', dir('wide')), list('wide'));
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
