import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';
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
function inThread(fails?: (session: string) => boolean) {
  const listeners: Record<string, ((message: FromLinesWorker) => void) | undefined> = {};
  const handle = createLinesHandler((message) => listeners.message?.(message));
  const worker = {
    postMessage: vi.fn((message: Parameters<typeof handle>[0]) => {
      if (message.type === 'search' && fails?.(message.session))
        listeners.message?.({ id: message.id, failed: true });
      else void handle(message);
    }),
    on: (event: string, listener: (message: FromLinesWorker) => void) => {
      listeners[event] = listener;
    },
    terminate: vi.fn(),
    fail: () => {
      listeners.error?.(undefined as never);
      listeners.exit?.(undefined as never);
    },
  };
  return worker;
}

function setup(fails?: (session: string) => boolean) {
  const workers: ReturnType<typeof inThread>[] = [];
  const failed = vi.fn();
  const search = createTerminalSearch({
    entry: 'worker.js',
    start: () => {
      const worker = inThread(fails);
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

it('searches a terminal whose drawing failed after healthy terminals with older output', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const { scrollback, read } = history({ live: ['old', 'new'], saved: true });
  vi.setSystemTime(1000);
  scrollback.record('old', 'needle old');
  vi.setSystemTime(1001);
  scrollback.record('new', 'needle new');
  let fails = true;
  const { search } = setup((id) => fails && id === 'new');
  const first = read.read('new', 'launch', 'from:');
  if (!first) throw new Error('Expected a terminal ring');
  expect(await search.search('new', first, { term: 'needle' })).toBeNull();
  fails = false;
  const found: string[] = [];
  await findTerminals(
    { history: read, search },
    ['old', 'new'].map((id) => ({ id, lastActiveAt: 1 })),
    { term: 'needle' },
    () => false,
    (id) => found.push(id),
  );
  expect(found).toEqual(['old', 'new']);
  search.close();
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
  const begin = (id: number) => told({ id, begun: true });
  /** The id of the last search posted for `session`. */
  const idOf = (session: string) =>
    posted.mock.calls
      .map(([message]) => message)
      .reduce((id, m) => (m.type === 'search' && m.session === session ? m.id : id), 0);
  /** The lines of this one are no longer kept. */
  const miss = (id: number) => told({ id, missing: true });
  /** What the last search posted hands over, if anything. */
  const lastRing = () => {
    const last = posted.mock.lastCall?.[0];
    return last?.type === 'search' ? last.ring?.map(({ data }) => data).join('') : undefined;
  };
  return { search, answer, answerTo, begin, miss, idOf, sessions, lastRing };
}

/** A ring of one output, as someone with this Clear mark reads it. */
const marked = (output: number, mark = '', part: 'all' | 'launch' = 'all') => ({
  ...ring(output, 'x'),
  version: `${output}:${part}:${mark}`,
  output,
  part,
});
const query = { term: 'x' };
const settled = (found: Promise<TerminalFound>) => {
  const answered = vi.fn<(found: TerminalFound) => void>();
  void found.then(answered);
  return answered;
};

it.each([
  { failed: 'all', launchToo: false },
  { failed: 'launch', launchToo: true },
] as const)(
  'answers everyone who waits for a terminal once its $failed part takes too long',
  async ({ failed, launchToo }) => {
    vi.useFakeTimers();
    const { search, begin, idOf, sessions } = held();
    const other = failed === 'all' ? 'launch' : 'all';
    void search.search('slow', marked(1, '', failed), query);
    const same = settled(search.search('slow', marked(1, 'mark', failed), query));
    const newer = settled(search.search('slow', marked(2, '', failed), query));
    const otherPart = settled(search.search('slow', marked(1, '', other), query));
    void search.search('good', marked(1), query);
    begin(1);
    await vi.advanceTimersByTimeAsync(2100);
    expect(same).toHaveBeenCalledWith(null);
    expect(newer).toHaveBeenCalledWith(null);
    expect(otherPart.mock.calls).toEqual(launchToo ? [[null]] : []);
    expect(sessions().slice(5)).toEqual(launchToo ? ['good'] : ['slow', 'good']);
    expect(idOf('good')).toBe(5);
    search.close();
  },
);

it.each([
  { failed: 'all', asked: 'launch', leftOut: false },
  { failed: 'launch', asked: 'all', leftOut: true },
  { failed: 'all', asked: 'all', leftOut: true },
] as const)(
  'after a failed $failed part, leaves out the $asked part whoever asks: $leftOut',
  async ({ failed, asked, leftOut }) => {
    vi.useFakeTimers();
    const { search, begin, sessions } = held();
    void search.search('slow', marked(1, 'mine', failed), query);
    begin(1);
    await vi.advanceTimersByTimeAsync(2100);
    for (const mark of ['theirs', 'mine', 'theirs']) {
      const answered = settled(search.search('slow', marked(1, mark, asked), query));
      await vi.advanceTimersByTimeAsync(0);
      if (leftOut) expect(answered).toHaveBeenCalledWith(null);
    }
    expect(sessions().length > 1).toBe(!leftOut);
    search.close();
  },
);

it('tries a terminal that failed again after a minute, then ever later, at most 15 minutes', async () => {
  vi.useFakeTimers();
  const { search, begin, idOf, sessions } = held();
  const fail = async () => {
    void search.search('slow', marked(1), query);
    begin(idOf('slow'));
    await vi.advanceTimersByTimeAsync(2100);
  };
  await fail();
  for (const seconds of [60, 120, 240, 480, 900, 900]) {
    const before = sessions().length;
    // The 2 s limit has 100 ms of this left over.
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1100);
    void search.search('slow', marked(1), query);
    expect(sessions(), `before ${seconds} s`).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(1200);
    await fail();
    expect(sessions(), `after ${seconds} s`).toHaveLength(before + 1);
  }
  search.close();
});

it('leaves a terminal that failed out for ten seconds, also after new output', async () => {
  vi.useFakeTimers();
  const { search, begin, answer, sessions } = held();
  void search.search('slow', marked(1), query);
  begin(1);
  await vi.advanceTimersByTimeAsync(2100);
  await vi.advanceTimersByTimeAsync(9000);
  expect(await search.search('slow', marked(2), query)).toBeNull();
  expect(sessions()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1100);
  const later = search.search('slow', marked(3), query);
  expect(sessions()).toHaveLength(2);
  answer();
  expect(await later).toMatchObject({ matches: [] });
  // It did in time, so what comes next is searched at once.
  void search.search('slow', marked(4), query);
  expect(sessions()).toHaveLength(3);
  search.close();
});

it('hands a terminal over again when its lines are no longer kept', async () => {
  const { search, answer, miss, idOf, lastRing } = held();
  const first = search.search('a', ring(1, 'x'), query);
  answer();
  await first;
  const second = search.search('a', ring(1, 'x'), query);
  expect(lastRing()).toBeUndefined();
  miss(idOf('a'));
  expect(lastRing()).toBe('x');
  answer();
  expect(await second).toMatchObject({ matches: [] });
  search.close();
});

it('reads a terminal again when it goes to a new worker', async () => {
  vi.useFakeTimers();
  const { search, begin, answer, idOf, sessions, lastRing } = held();
  let now: ReturnType<typeof ring> | null = ring(2, 'new');
  const asker = (person: string) => ({ person, cancelled: () => false, again: () => now });
  void search.search('slow', ring(1, 'x'), query, asker('sam'));
  const waits = search.search('a', ring(1, 'old'), query, asker('alex'));
  begin(1);
  await vi.advanceTimersByTimeAsync(2100);
  expect(lastRing()).toBe('new');
  answer();
  await waits;
  // Kept as what it is: the same version is not handed over again, and a newer one is.
  const same = search.search('a', ring(2, 'new'), query);
  expect(lastRing()).toBeUndefined();
  answer();
  await same;

  await vi.advanceTimersByTimeAsync(60_000);
  now = null;
  const before = sessions().length;
  void search.search('other', ring(1, 'x'), query, asker('sam'));
  const hidden = search.search('a', ring(3, 'x'), query, asker('alex'));
  begin(idOf('other'));
  await vi.advanceTimersByTimeAsync(2100);
  expect(await hidden).toEqual({ matches: [], more: false });
  expect(sessions()).toHaveLength(before + 2);
  search.close();
});

it('gives its worker a limit of memory', async () => {
  const folder = fs.mkdtempSync(path.join(tmpdir(), 'conduit-find-'));
  const entry = path.join(folder, 'worker.cjs');
  fs.writeFileSync(
    entry,
    `const { parentPort, resourceLimits } = require('node:worker_threads');
    parentPort.on('message', ({ id }) => {
      const text = String(resourceLimits.maxOldGenerationSizeMb);
      parentPort.postMessage({ id, matches: [{ text, at: [0, 1], sameBelow: 0 }], more: false });
    });`,
  );
  const search = createTerminalSearch({ entry, failed: () => {} });
  try {
    expect(texts(await search.search('a', ring(1, 'x'), query))).toEqual(['512']);
  } finally {
    search.close();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

it('does not count the time a terminal waits behind others against it', async () => {
  vi.useFakeTimers();
  const { search, begin, answerTo, sessions } = held();
  const all = Array.from({ length: 8 }, (_, i) =>
    settled(search.search(`t${i}`, marked(1), query)),
  );
  for (let id = 1; id <= all.length; id++) {
    begin(id);
    await vi.advanceTimersByTimeAsync(1900);
    answerTo(id);
  }
  await vi.advanceTimersByTimeAsync(0);
  for (const answered of all)
    expect(answered).toHaveBeenCalledWith({ id: expect.any(Number), matches: [], more: false });
  expect(sessions()).toHaveLength(8);
  search.close();
});

it('gives up on a worker that never begins', async () => {
  vi.useFakeTimers();
  const { search } = held();
  const answered = settled(search.search('a', marked(1), query));
  await vi.advanceTimersByTimeAsync(10_100);
  expect(answered).toHaveBeenCalledWith(null);
  search.close();
});

it('takes an answer that is already there when the loop was held past the limit', async () => {
  const { port1, port2 } = new MessageChannel();
  const search = createTerminalSearch({
    entry: 'worker.js',
    start: () => {
      let told: (message: FromLinesWorker) => void = () => {};
      let id = 0;
      port1.on('message', (message: FromLinesWorker) => {
        told(message);
        if (!('begun' in message)) return;
        // The answer is sent, then the loop is held until the limit is long over.
        setImmediate(() => {
          port2.postMessage({ id, matches: [], more: false });
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2100);
        });
      });
      return {
        postMessage: (message: Parameters<LinesWorker['postMessage']>[0]) => {
          if (message.type !== 'search') return;
          id = message.id;
          port2.postMessage({ id, begun: true });
        },
        on: (event: string, listener: (message: FromLinesWorker) => void) => {
          if (event === 'message') told = listener;
        },
        terminate: () => {},
      };
    },
    failed: () => {},
  });
  try {
    expect(await search.search('a', marked(1), query)).toMatchObject({ matches: [] });
  } finally {
    search.close();
    port1.close();
  }
}, 20_000);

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

it('versions the output apart from what each asker cleared', () => {
  const { scrollback } = history({ live: ['a'], saved: true });
  scrollback.record('a', 'needle\r\n');
  scrollback.cleared('a', 'sam');
  const sam = scrollback.read('a', 'all', undefined, 'sam');
  const alex = scrollback.read('a', 'all', undefined, 'alex');
  expect(sam?.version).not.toBe(alex?.version);
  expect(sam?.output).toBeDefined();
  expect(sam?.output).toBe(alex?.output);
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
    // As xterm does it: from its own timer, where nothing around the replay can catch it.
    if (session === 'ends later') return setTimeout(() => { throw new Error('gone'); });
    parentPort.postMessage({ id, matches: [], more: false });
  });
`;

it('fails only the terminal that takes longer than its time, and leaves it out for a while', async () => {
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
    // Also after new output, or one that prints all the time would take its 2 s from every search.
    expect(await search.search('stuck', ring(2, 'x'), query)).toBeNull();
    expect(await search.search('a', ring(1, 'x'), query)).toMatchObject(none);
    expect(started).toBe(2);
  } finally {
    search.close();
  }
}, 20_000);

it.each(['ends', 'ends later'])(
  'sends the others that wait to a new worker when one terminal %s it',
  async (session) => {
    const search = createTerminalSearch({
      entry: STUCK_ON_ONE,
      start: (code) => new Worker(code, { eval: true }) as LinesWorker,
      failed: () => {},
    });
    try {
      const ends = search.search(session, ring(1, 'x'), { term: 'x' });
      const waiting = search.search('a', ring(1, 'x'), { term: 'x' });
      expect(await ends).toBeNull();
      expect(await waiting).toMatchObject({ matches: [] });
    } finally {
      search.close();
    }
  },
  20_000,
);

it('fails only the terminal that ended the worker when its error overtakes its last message', async () => {
  const workers: Record<string, (message?: unknown) => void>[] = [];
  const posted: { id: number; session: string }[] = [];
  const search = createTerminalSearch({
    entry: '',
    start: () => {
      const heard: Record<string, (message?: unknown) => void> = {};
      workers.push(heard);
      return {
        postMessage: (message: unknown) => posted.push(message as (typeof posted)[number]),
        on: (event: string, listener: (message?: unknown) => void) => {
          heard[event] = listener;
        },
        terminate: () => {},
      } as LinesWorker;
    },
    failed: () => {},
  });
  try {
    const ends = search.search('ends', ring(1, 'x'), { term: 'x' });
    const waiting = search.search('a', ring(1, 'x'), { term: 'x' });
    const [first] = workers;
    first?.error?.();
    first?.message?.({ id: posted[0]?.id, begun: true });
    first?.exit?.();
    expect(await ends).toBeNull();
    expect(workers).toHaveLength(2);
    workers[1]?.message?.({ id: posted.at(-1)?.id, matches: [], more: false });
    expect(await waiting).toMatchObject({ matches: [] });
  } finally {
    search.close();
  }
});
