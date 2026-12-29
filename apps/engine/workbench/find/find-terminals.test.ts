import { Worker } from 'node:worker_threads';
import type { FindReply } from '@conduit/workspace/contracts/find';
import type { SessionView } from '@conduit/workspace/contracts/server-protocol';
import { afterEach, expect, it, vi } from 'vitest';
import { ServerScrollback } from '../../scrollback';
import {
  RELAUNCH_MARKER,
  type ScrollbackRing,
  serializeScrollback,
} from '../../sessions/scrollback-persistence';
import { createFindPart } from './find-part';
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
function history(options: { live: string[]; saved: boolean; generation?: number }) {
  const scrollback = new ServerScrollback({
    files: { read: () => undefined, write: () => {}, remove: () => {} },
    emit: () => {},
    sizeOf: () => ({ cols: 20, rows: 4 }),
    recording: () => false,
  });
  const read: TerminalHistory = {
    read: (id, part, person) => scrollback.read(id, part, options.generation, person),
    live: (id) => options.live.includes(id),
    saved: () => options.saved,
    windowsPty: () => null,
    onForgotten: (listener) => scrollback.onForgotten(listener),
    cleared: (id, person) => scrollback.cleared(id, person),
    keepCleared: (asker, may) => scrollback.keepCleared(asker, may),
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
  const version = () => read.read('a', 'all', 'local')?.version;
  const before = version();
  scrollback.record('a', ' more');
  expect(version()).not.toBe(before);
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
    read(id, part, person) {
      reads.set(id, (reads.get(id) ?? 0) + 1);
      if (id === 'a' && reads.get(id) === 2) throw new Error('gone');
      return read.read(id, part, person);
    },
  };
  expect(Object.fromEntries(await searched(failing, ['a', 'b']))).toEqual({
    a: undefined,
    b: ['needle b'],
  });
});

/** A session that was relaunched: one line from before, one from the launch that runs or ran last. */
function relaunched(options: { live: boolean; saved: boolean }) {
  const { scrollback, read } = history({ live: options.live ? ['a'] : [], saved: options.saved });
  scrollback.record('a', 'needle earlier\r\n');
  scrollback.launchStarted('a');
  scrollback.record('a', 'needle now\r\n');
  const { search } = setup();
  return async (local: boolean) => {
    const found: string[] = [];
    await findTerminals(
      { history: read, search },
      [{ id: 'a', lastActiveAt: 1 }],
      { term: 'needle', local },
      () => false,
      (_, result) => found.push(...(texts(result) ?? [])),
    );
    return found;
  };
}

const BOTH = ['needle now', 'needle earlier'];

it.each([
  { live: true, saved: true, local: BOTH, other: ['needle now'] },
  { live: true, saved: false, local: ['needle now'], other: ['needle now'] },
  { live: false, saved: true, local: BOTH, other: BOTH },
  { live: false, saved: false, local: [], other: [] },
])(
  'searches what each asker is shown of a relaunched terminal: live $live, saved $saved',
  async ({ live, saved, local, other }) => {
    const ownerFirst = relaunched({ live, saved });
    expect([await ownerFirst(true), await ownerFirst(false), await ownerFirst(true)]).toEqual([
      local,
      other,
      local,
    ]);
    const otherFirst = relaunched({ live, saved });
    expect([await otherFirst(false), await otherFirst(true), await otherFirst(false)]).toEqual([
      other,
      local,
      other,
    ]);
  },
);

it('searches only the last launch of a live terminal that has no recorded mark', async () => {
  const { scrollback, read } = history({ live: ['a'], saved: true });
  scrollback.record('a', `needle earlier\r\n${RELAUNCH_MARKER}needle now\r\n`);
  const { search } = setup();
  const found: string[] = [];
  await findTerminals(
    { history: read, search },
    [{ id: 'a', lastActiveAt: 1 }],
    { term: 'needle' },
    () => false,
    (_, result) => found.push(...(texts(result) ?? [])),
  );
  expect(found).toEqual(['needle now']);
});

it('reads the saved file of an ended terminal once for two searches', async () => {
  const blob = serializeScrollback({
    version: 2,
    sessionId: 'a',
    segments: [{ data: 'needle saved', geometry: { cols: 20, rows: 4 } }],
  });
  const file = vi.fn(() => blob);
  const scrollback = new ServerScrollback({
    files: { read: file, write: () => {}, remove: () => {} },
    emit: () => {},
    sizeOf: () => undefined,
    recording: () => true,
  });
  const { search } = setup();
  const read: TerminalHistory = {
    read: (id, part) => scrollback.read(id, part),
    live: () => false,
    saved: () => true,
    windowsPty: () => null,
    onForgotten: () => {},
    cleared: () => {},
    keepCleared: () => {},
  };
  for (const term of ['needle', 'saved']) {
    const found: string[] = [];
    await findTerminals(
      { history: read, search },
      [{ id: 'a', lastActiveAt: 1 }],
      { term },
      () => false,
      (_, result) => found.push(...(texts(result) ?? [])),
    );
    expect(found).toEqual(['needle saved']);
  }
  expect(file).toHaveBeenCalledTimes(1);
});

it('leaves what one person cleared out of their search alone, however they take turns', async () => {
  const { scrollback, read } = history({ live: ['a'], saved: true, generation: 1 });
  const { search } = setup();
  const found = async (asker: { local?: boolean; person?: string }) => {
    const lines: string[] = [];
    await findTerminals(
      { history: read, search },
      [{ id: 'a', lastActiveAt: 1 }],
      { term: 'needle', ...asker },
      () => false,
      (_, result) => lines.push(...(texts(result) ?? [])),
    );
    return lines;
  };
  const here = { local: true };
  const sam = { person: 'sam' };
  const alex = { person: 'alex' };
  scrollback.launchStarted('a', 1);
  scrollback.record('a', 'needle one\r\n');
  expect(await found(sam)).toEqual(['needle one']);
  // Nothing is appended here, and the answer changes all the same.
  scrollback.cleared('a', 'from:sam');
  for (const _ of [1, 2]) {
    expect(await found(sam)).toEqual([]);
    expect(await found(alex)).toEqual(['needle one']);
    expect(await found(here)).toEqual(['needle one']);
  }
  scrollback.record('a', 'needle two\r\n');
  scrollback.cleared('a', 'local');
  scrollback.record('a', 'needle three\r\n');
  for (const _ of [1, 2]) {
    expect(await found(here)).toEqual(['needle three']);
    expect(await found(sam)).toEqual(['needle three', 'needle two']);
    expect(await found(alex)).toEqual(['needle three', 'needle two', 'needle one']);
  }
  // Only Search leaves it out: a terminal opened now is shown all of it.
  expect(scrollback.replayForView('a')?.data).toContain('needle one');
});

it('asks whether scrollback is saved as each terminal is read', async () => {
  const options = { live: [], saved: true };
  const { scrollback, read } = history(options);
  for (const id of ['a', 'b']) scrollback.record(id, `needle ${id}`);
  const { search } = setup();
  const found: string[] = [];
  await findTerminals(
    { history: read, search },
    ['a', 'b'].map((id) => ({ id, lastActiveAt: 1 })),
    { term: 'needle' },
    () => false,
    (id) => {
      found.push(id);
      options.saved = false;
    },
  );
  expect(found).toHaveLength(1);
});

const MANY = 200;

/** The first part of a search over one large terminal, then `change`, then the parts that waited. */
async function between(
  local: boolean,
  change: (
    run: ReturnType<typeof history>,
    options: { saved: boolean; generation: number },
  ) => void,
) {
  const options = { live: ['a'], saved: true, generation: 1 };
  const run = history(options);
  run.scrollback.launchStarted('a', 1);
  // Three bytes a character, so that the hits don't fit into one part.
  for (let i = 0; i < MANY; i++)
    run.scrollback.record('a', `needle ${i} ${'\u20ac'.repeat(230)}\r\n`);
  const { search } = setup();
  const part = createFindPart({
    scope: {} as never,
    sessions: () => [{ id: 'a', lastActiveAt: 1 } as SessionView],
    may: () => true,
    sources: () => ({}) as never,
    local,
    person: local ? undefined : 'sam',
    terminals: { history: run.read, search },
    ms: 60_000,
    warn: () => {},
  });
  const ask = (request: object) =>
    part.call('find', [request], undefined as never) as Promise<FindReply>;
  const first = await ask({ do: 'start', id: '1', query: { kind: 'terminal', term: 'needle' } });
  expect(first.end).toBeUndefined();
  change(run, options);
  let reply = first;
  let later = 0;
  while (!reply.end) {
    reply = await ask({ do: 'next', id: '1' });
    later += reply.hits.length;
  }
  part.close();
  return { waiting: MANY - first.hits.length, later, skipped: reply.skipped };
}

it.each([
  [
    'scrollback stops being saved',
    true,
    (_: unknown, options: { saved: boolean }) => {
      options.saved = false;
    },
  ],
  [
    'the agent is started again, from elsewhere',
    false,
    (run: ReturnType<typeof history>, o: { generation: number }) => {
      run.scrollback.launchStarted('a', 2);
      o.generation = 2;
    },
  ],
  [
    'the asker clears the terminal',
    true,
    (run: ReturnType<typeof history>) => run.scrollback.cleared('a', 'local'),
  ],
  [
    'a Clear of the asker has come and its mark gone',
    true,
    (run: ReturnType<typeof history>) => {
      run.scrollback.cleared('a', 'local');
      run.scrollback.keepCleared('local', () => false);
    },
  ],
] as const)('sends none of the waiting hits once %s', async (_, local, change) => {
  const { later, skipped } = await between(local, change as never);
  expect({ later, skipped }).toEqual({ later: 0, skipped: 1 });
});

it.each([
  ['new output comes', false, (run) => run.scrollback.record('a', 'needle new\r\n')],
  ['another person clears the terminal', true, (run) => run.scrollback.cleared('a', 'from:sam')],
  ['the agent is started again, here', true, (run) => run.scrollback.launchStarted('a', 2)],
  [
    'another person loses their mark',
    true,
    (run) => {
      run.scrollback.cleared('a', 'from:sam');
      run.scrollback.keepCleared('from:sam', () => false);
    },
  ],
] satisfies [string, boolean, Parameters<typeof between>[1]][])(
  'sends the waiting hits when %s',
  async (_, local, change) => {
    const { waiting, later, skipped } = await between(local, change);
    expect({ later, skipped }).toEqual({ later: waiting, skipped: 0 });
  },
);

/** A worker that answers only when told to. */
function held() {
  let told: (message: FromLinesWorker) => void = () => {};
  const posted = vi.fn<LinesWorker['postMessage']>();
  const search = createTerminalSearch({
    entry: 'worker.js',
    start: () => ({
      postMessage: posted,
      on: (event: string, listener: (message: FromLinesWorker) => void) => {
        if (event === 'message') told = listener;
      },
      terminate: () => {},
    }),
    failed: () => {},
  });
  const answer = () => {
    const last = posted.mock.lastCall?.[0];
    if (last?.type === 'search') told({ id: last.id, matches: [], more: false });
  };
  const sessions = () =>
    posted.mock.calls.map(([message]) => (message.type === 'search' ? message.session : ''));
  const answerTo = (id: number) => told({ id, matches: [], more: false });
  return { search, answer, answerTo, sessions };
}

it('hands the worker one terminal of a person at a time, and none of a search that ended', async () => {
  const { search, answer, answerTo, sessions } = held();
  let ended = false;
  const asker = (person: string, cancelled = () => false) => ({
    person,
    cancelled,
    again: () => ring(1, 'x'),
  });
  const query = { term: 'x' };
  const first = search.search('a', ring(1, 'x'), query, asker('sam'));
  const second = search.search(
    'b',
    ring(1, 'x'),
    query,
    asker('sam', () => ended),
  );
  const third = search.search('c', ring(1, 'x'), query, asker('sam'));
  void search.search('d', ring(1, 'x'), query, asker('alex'));
  expect(sessions()).toEqual(['a', 'd']);
  ended = true;
  // The first one posted: `a`.
  answerTo(1);
  await first;
  await second;
  await vi.waitFor(() => expect(sessions()).toEqual(['a', 'd', 'c']));
  answer();
  await third;
});

/** One engine run after another over the same saved files. `running`: the generation of the live terminal. */
function engineRuns() {
  const disk = new Map<string, string>();
  return (saved: boolean) => {
    const scrollback = new ServerScrollback({
      files: {
        read: (name) => disk.get(name),
        write: (name, blob) => void disk.set(name, blob),
        remove: (name) => void disk.delete(name),
      },
      emit: () => {},
      sizeOf: () => ({ cols: 40, rows: 4 }),
      recording: () => saved,
    });
    const { search } = setup();
    const found = async (running: number, asker: { local?: boolean; person?: string }) => {
      const lines: string[] = [];
      await findTerminals(
        {
          history: {
            read: (id, part, person) => scrollback.read(id, part, running, person),
            live: () => true,
            saved: () => saved,
            windowsPty: () => null,
            onForgotten: () => {},
            cleared: () => {},
            keepCleared: () => {},
          },
          search,
        },
        [{ id: 'a', lastActiveAt: 1 }],
        { term: 'needle', ...asker },
        () => false,
        (_, result) => lines.push(...(texts(result) ?? [])),
      );
      return lines;
    };
    return { scrollback, found };
  };
}

const ELSEWHERE = [{ person: 'guest' }, { person: 'owner' }];

it('does not take the mark of an earlier launch for the current one', async () => {
  const run = engineRuns();
  const first = run(true);
  first.scrollback.record('a', 'needle before\r\n');
  first.scrollback.launchStarted('a', 1);
  first.scrollback.record('a', 'needle first launch\r\n');
  await first.scrollback.flushPending();
  const unsaved = run(false);
  unsaved.scrollback.launchStarted('a', 2);
  unsaved.scrollback.record('a', 'needle second launch\r\n');
  await unsaved.scrollback.flushPending();
  const after = run(true);
  // Untouched, then with output of this run.
  for (const asker of ELSEWHERE) expect(await after.found(2, asker)).toEqual([]);
  after.scrollback.record('a', 'needle live\r\n');
  for (const asker of ELSEWHERE) expect(await after.found(2, asker)).toEqual(['needle live']);
});

it.each([true, false])(
  'finds what the same launch wrote before the engine started again, saving %s',
  async (saved) => {
    const run = engineRuns();
    const first = run(true);
    first.scrollback.record('a', 'needle before\r\n');
    first.scrollback.launchStarted('a', 1);
    first.scrollback.record('a', 'needle of this launch\r\n');
    await first.scrollback.flushPending();
    const after = run(saved);
    for (const asker of ELSEWHERE)
      expect(await after.found(1, asker)).toEqual(['needle of this launch']);
    after.scrollback.record('a', 'needle live\r\n');
    for (const asker of ELSEWHERE)
      expect(await after.found(1, asker)).toEqual(['needle live', 'needle of this launch']);
  },
);

/** A worker thread that never gets to the end of the terminal `stuck`, and answers the others at once. */
const STUCK_ON_ONE = `
  const { parentPort } = require('node:worker_threads');
  parentPort.on('message', ({ type, id, session }) => {
    if (type !== 'search') return;
    parentPort.postMessage({ id, begun: true });
    while (session === 'stuck');
    if (session === 'ends') throw new Error('gone');
    parentPort.postMessage({ id, matches: [], more: false });
  });
`;

it('fails only the terminal that takes longer than its time, and leaves it out until new output', async () => {
  let started = 0;
  const search = createTerminalSearch({
    entry: STUCK_ON_ONE,
    start: (code) => {
      started += 1;
      return new Worker(code, { eval: true }) as LinesWorker;
    },
    failed: () => {},
  });
  const query = { term: 'x' };
  const none = { matches: [], more: false };
  try {
    const from = performance.now();
    const stuck = search.search('stuck', ring(1, 'x'), query);
    const waiting = search.search('a', ring(1, 'x'), query);
    expect(await stuck).toBeNull();
    expect(await waiting).toMatchObject(none);
    expect(performance.now() - from).toBeLessThan(3000);
    expect(started).toBe(2);
    expect(await search.search('stuck', ring(1, 'x'), query)).toBeNull();
    expect(await search.search('a', ring(1, 'x'), query)).toMatchObject(none);
    expect(started).toBe(2);
    // New output: it is tried again.
    expect(await search.search('stuck', ring(2, 'x'), query)).toBeNull();
    expect(await search.search('a', ring(1, 'x'), query)).toMatchObject(none);
    expect(started).toBe(3);
  } finally {
    search.close();
  }
}, 20_000);

it('sends the others that wait to a new worker when one terminal ends it', async () => {
  const search = createTerminalSearch({
    entry: STUCK_ON_ONE,
    start: (code) => new Worker(code, { eval: true }) as LinesWorker,
    failed: () => {},
  });
  try {
    const ends = search.search('ends', ring(1, 'x'), { term: 'x' });
    const waiting = search.search('a', ring(1, 'x'), { term: 'x' });
    expect(await ends).toBeNull();
    expect(await waiting).toMatchObject({ matches: [] });
  } finally {
    search.close();
  }
}, 20_000);
