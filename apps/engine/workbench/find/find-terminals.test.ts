import { afterEach, expect, it, vi } from 'vitest';
import { ServerScrollback } from '../../scrollback';
import type { ScrollbackRing } from '../../sessions/scrollback-persistence';
import {
  createTerminalSearch,
  findTerminals,
  type LinesWorker,
  type TerminalFound,
  type TerminalHistory,
} from './find-terminals';
import { createLinesHandler, type FromLinesWorker } from './terminal-lines-worker';

afterEach(() => vi.useRealTimers());

/** The worker's handler in this thread. */
function inThread() {
  const listeners: Record<string, ((message: FromLinesWorker) => void) | undefined> = {};
  const handle = createLinesHandler((message) => listeners.message?.(message));
  const worker = {
    postMessage: vi.fn((message: Parameters<typeof handle>[0]) => void handle(message)),
    on: (event: string, listener: (message: FromLinesWorker) => void) => {
      listeners[event] = listener;
    },
    terminate: vi.fn(),
    fail: () => listeners.error?.(undefined as never),
  };
  return worker;
}

function setup() {
  const workers: ReturnType<typeof inThread>[] = [];
  const failed = vi.fn();
  const search = createTerminalSearch({
    entry: 'worker.js',
    start: () => {
      const worker = inThread();
      workers.push(worker);
      return worker as LinesWorker;
    },
    failed,
  });
  return { search, workers, failed };
}

const ring = (version: number, data: string) => ({
  version,
  segments: vi.fn<() => ScrollbackRing>(() => [{ data, geometry: { cols: 20, rows: 4 } }]),
});
const texts = (found: TerminalFound) => found?.matches.map((match) => match.text);

it('copies a ring over only after new output', async () => {
  const { search } = setup();
  const first = ring(1, 'needle one');
  await search.search('a', first, { term: 'needle' });
  expect(texts(await search.search('a', first, { term: 'one' }))).toEqual(['needle one']);
  expect(first.segments).toHaveBeenCalledTimes(1);
  expect(texts(await search.search('a', ring(2, 'needle two'), { term: 'needle' }))).toEqual([
    'needle two',
  ]);
});

it('drops the lines of a terminal that is forgotten', async () => {
  const { search, workers } = setup();
  const kept = ring(1, 'needle');
  await search.search('a', kept, { term: 'needle' });
  search.forget('a');
  expect(workers[0].postMessage).toHaveBeenLastCalledWith({ type: 'forget', session: 'a' });
  // The same version again is copied again: nothing of the old one is left.
  await search.search('a', kept, { term: 'needle' });
  expect(kept.segments).toHaveBeenCalledTimes(2);
});

it('counts a failed worker as skipped, and the next search gets a new one', async () => {
  const { search, workers, failed } = setup();
  const one = ring(1, 'needle');
  const waiting = search.search('a', one, { term: 'needle' });
  workers[0].fail();
  expect(await waiting).toBeNull();
  expect(failed).toHaveBeenCalledTimes(1);
  expect(workers[0].terminate).toHaveBeenCalled();
  expect(texts(await search.search('a', one, { term: 'needle' }))).toEqual(['needle']);
  expect(workers).toHaveLength(2);
});

it('ends the worker after a minute idle and on close', async () => {
  vi.useFakeTimers();
  const { search, workers } = setup();
  const found = search.search('a', ring(1, 'x'), { term: 'x' });
  await vi.advanceTimersByTimeAsync(100);
  await found;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(workers[0].terminate).toHaveBeenCalled();
  const again = search.search('a', ring(1, 'x'), { term: 'x' });
  search.close();
  expect(await again).toBeNull();
  expect(workers[1].terminate).toHaveBeenCalled();
});

/** Rings of the real store, which writes nothing here. */
function history(options: { live: string[]; saved: boolean }) {
  const scrollback = new ServerScrollback({
    files: { read: () => undefined, write: () => {}, remove: () => {} },
    emit: () => {},
    sizeOf: () => ({ cols: 20, rows: 4 }),
    recording: () => false,
  });
  const read: TerminalHistory = {
    read: (id) => scrollback.read(id),
    live: (id) => options.live.includes(id),
    saved: () => options.saved,
    windowsPty: () => null,
    onForgotten: (listener) => scrollback.onForgotten(listener),
  };
  return { scrollback, read };
}

async function searched(read: TerminalHistory, ids: string[]) {
  const { search } = setup();
  const found: [string, string[] | undefined][] = [];
  await findTerminals(
    { history: read, search },
    ids.map((id) => ({ id, lastActiveAt: 1 })),
    { term: 'needle' },
    () => false,
    (id, result) => found.push([id, texts(result)]),
  );
  return found;
}

it('searches the newest output first, and ended sessions only where scrollback is saved', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  for (const saved of [true, false]) {
    const { scrollback, read } = history({ live: ['old', 'new'], saved });
    for (const [at, id] of ['ended', 'old', 'new'].entries()) {
      vi.setSystemTime(1000 + at);
      scrollback.record(id, `needle ${id}`);
    }
    expect((await searched(read, ['old', 'ended', 'none', 'new'])).map(([id]) => id)).toEqual(
      saved ? ['new', 'old', 'ended'] : ['new', 'old'],
    );
  }
});

it('a forgotten session has no ring, and says so to who listens', async () => {
  const { scrollback, read } = history({ live: ['a'], saved: true });
  const gone = vi.fn();
  read.onForgotten(gone);
  scrollback.record('a', 'needle');
  const before = read.read('a')?.version;
  scrollback.record('a', ' more');
  expect(read.read('a')?.version).not.toBe(before);
  scrollback.forget('a');
  expect(gone).toHaveBeenCalledWith('a');
  expect(await searched(read, ['a'])).toEqual([]);
});

it('counts a terminal that fails at its second read as skipped, and searches the others', async () => {
  const { scrollback, read } = history({ live: ['a', 'b'], saved: true });
  for (const id of ['a', 'b']) scrollback.record(id, `needle ${id}`);
  const reads = new Map<string, number>();
  const failing: TerminalHistory = {
    ...read,
    read(id) {
      reads.set(id, (reads.get(id) ?? 0) + 1);
      if (id === 'a' && reads.get(id) === 2) throw new Error('gone');
      return read.read(id);
    },
  };
  expect(Object.fromEntries(await searched(failing, ['a', 'b']))).toEqual({
    a: undefined,
    b: ['needle b'],
  });
});
