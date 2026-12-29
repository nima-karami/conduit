import type { HostToWebview } from '@conduit/workspace/protocol';
import { expect, it, vi } from 'vitest';
import { createSendQueue } from './send-queue';

type Doc = Extract<HostToWebview, { type: 'fileContent' }>['doc'];
const file = (path: string, content = ''): HostToWebview => ({
  type: 'fileContent',
  doc: { path, content, language: 'markdown', truncated: false, binary: false } satisfies Doc,
});
const folder = (path: string): HostToWebview => ({ type: 'dirEntries', path, entries: [] });
const changed = (path: string): HostToWebview => ({ type: 'fileChanged', path });
/** News that never becomes one with other news. */
const event = (n: number): HostToWebview => ({ type: 'error', message: `event ${n}` });
const moved = (root: string, dirs?: string[]): HostToWebview => ({
  type: 'fsChanged',
  root,
  folders: [root],
  ...(dirs && { dirs }),
});
const label = (m: HostToWebview) => {
  if (m.type === 'fileContent') return `file ${m.doc.path}`;
  if (m.type === 'dirEntries') return `folder ${m.path}`;
  if (m.type === 'fileChanged') return `changed ${m.path}`;
  if (m.type === 'fsChanged') return `moved ${m.root}`;
  return m.type === 'error' ? m.message : m.type;
};

/** Another device that confirms a message only when told to. */
function device() {
  const sent: HostToWebview[] = [];
  const waiting: ((arrived: boolean) => void)[] = [];
  const queue = createSendQueue((message) => {
    sent.push(message);
    return new Promise((resolve) => waiting.push(resolve));
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    queue,
    sent,
    waiting,
    settle,
    labels: () => sent.map(label),
    async confirm(times = 1) {
      for (let i = 0; i < times; i++) waiting.shift()?.(true);
      await settle();
    },
    async all() {
      while (waiting.length) {
        waiting.shift()?.(true);
        await settle();
      }
    },
    click(path: string, content?: string) {
      queue.reading(path, true);
      return queue.send(file(path, content));
    },
  };
}
/** Eight under way: seven of the others and the one in the place kept for a click. */
async function full(d: ReturnType<typeof device>) {
  for (let i = 0; i < 7; i++) void d.queue.send(event(i));
  void d.click('/other/first.md');
  await d.settle();
  expect(d.sent).toHaveLength(8);
}

it('sends a clicked file next when eight are under way and ten wait', async () => {
  const d = device();
  await full(d);
  for (let i = 0; i < 10; i++) void d.queue.send(event(100 + i));
  void d.click('/a.md');
  await d.settle();
  expect(d.sent).toHaveLength(8);
  await d.confirm();
  expect(d.labels()[8]).toBe('file /a.md');
  await d.all();
  expect(d.labels().slice(9)).toEqual(Array.from({ length: 10 }, (_, i) => `event ${100 + i}`));
});

it('sends a clicked file at once while others fill their places', async () => {
  const d = device();
  for (let i = 0; i < 10; i++) void d.queue.send(event(i));
  expect(d.sent).toHaveLength(7);
  void d.click('/a.md');
  expect(d.labels()[7]).toBe('file /a.md');
  // The kept place is for one, and only for a click.
  void d.click('/b.md');
  expect(d.sent).toHaveLength(8);
});

it('sends the newest click first, then what was read, then news', async () => {
  const d = device();
  await full(d);
  void d.queue.send(event(100));
  void d.queue.send(folder('/x'));
  void d.click('/a.md');
  void d.click('/b.md');
  await d.all();
  expect(d.labels().slice(8)).toEqual(['file /b.md', 'file /a.md', 'folder /x', 'event 100']);
});

it('does not take a file that the app read again by itself for a click', async () => {
  const d = device();
  await full(d);
  d.queue.reading('/a.md', false);
  void d.queue.send(file('/a.md'));
  void d.click('/b.md');
  await d.all();
  expect(d.labels().slice(8)).toEqual(['file /b.md', 'file /a.md']);
});

it('keeps the order of messages about the same file, folder or repository', async () => {
  const d = device();
  await full(d);
  void d.queue.send(event(100));
  void d.queue.send(moved('/r'));
  void d.queue.send(changed('/r/a.md'));
  void d.queue.send(folder('/r2'));
  void d.click('/r/a.md');
  await d.all();
  expect(d.labels().slice(8)).toEqual([
    'moved /r',
    'changed /r/a.md',
    'file /r/a.md',
    'folder /r2',
    'event 100',
  ]);
});

it('lets the text of a file pass what git says, and what happens in other folders', async () => {
  const d = device();
  await full(d);
  const git = delta('s', false, { '/r': { step: 1 } });
  void d.queue.send(git);
  void d.queue.send(moved('/r', ['/r/other']));
  void d.queue.send(changed('/r/b.md'));
  void d.queue.send(moved('/q', ['/q']));
  void d.queue.send(event(100), undefined, () => false);
  void d.click('/r/a.md');
  await d.all();
  expect(d.labels()[8]).toBe('file /r/a.md');
});

it.each<[string, HostToWebview | null]>([
  ['its folder was changed', moved('/r', ['/r/docs'])],
  ['a folder above it was changed', moved('/r', ['/r'])],
  ['nobody can say which folder changed', moved('/r')],
  ['a folder above it was listed', folder('/r')],
  ['the file itself changed', changed('/r/docs/a.md')],
  ['its project is shared differently, or its session has other folders', null],
])('keeps the text of a file behind older news: %s', async (_, news) => {
  const d = device();
  await full(d);
  if (news) void d.queue.send(news);
  else void d.queue.send(event(100), undefined, () => true);
  void d.click('/r/docs/a.md');
  await d.all();
  expect(d.labels()[8]).toBe(news ? label(news) : 'event 100');
  expect(d.labels()[9]).toBe('file /r/docs/a.md');
});

it.each<[string, HostToWebview]>([
  ['a folder', folder('/r/docs')],
  ['a diff', { type: 'fileDiff', doc: { path: '/r/a.md' } } as HostToWebview],
  ['a check of a file on the side', { ...file('/r/a.md'), requestId: 1 } as HostToWebview],
])('keeps %s behind a list that tells of other access or folders', async (_, read) => {
  const d = device();
  await full(d);
  void d.queue.send(event(100), undefined, () => true);
  void d.queue.send(read);
  await d.all();
  expect(d.sent.slice(8)).toEqual([event(100), read]);
});

it('keeps folders and diffs in order with what git says', async () => {
  const d = device();
  await full(d);
  const git = delta('s', false, { '/r': { step: 1 } });
  void d.queue.send(git);
  void d.queue.send(folder('/r/docs'));
  await d.all();
  expect(d.labels().slice(8)).toEqual(['repoDelta', 'folder /r/docs']);
});

it('lets an action keep its place behind the list that names what it made', async () => {
  const d = device();
  await full(d);
  void d.queue.send(() => event(1));
  void d.queue.send({ type: 'project:created', id: 'p' } as HostToWebview);
  await d.all();
  expect(d.labels().slice(8)).toEqual(['event 1', 'project:created']);
});

it('sends the message that waits longest within sixteen, whatever comes meanwhile', async () => {
  const d = device();
  await full(d);
  void d.queue.send(event(1000));
  const from = d.sent.length;
  for (let i = 0; !d.labels().includes('event 1000'); i++) {
    void d.click(`/click/${i}.md`);
    void d.queue.send(folder(`/read/${i}`));
    await d.confirm();
    expect(d.sent.length - from).toBeLessThanOrEqual(16);
  }
});

it('takes a file out when its tab is closed, and one that is still being read', async () => {
  const d = device();
  await full(d);
  d.queue.tabs(['/a.md', '/b.md', '/c.md']);
  let left = false;
  void d.click('/a.md').then(() => {
    left = true;
  });
  const answered = d.queue.reading('/b.md', true);
  void d.click('/c.md');
  d.queue.tabs(['/c.md']);
  await d.settle();
  expect(left).toBe(true);
  void d.queue.send(file('/b.md'));
  answered();
  // Asked for again, it is wanted again.
  void d.click('/a.md', 'again');
  await d.all();
  expect(d.labels().slice(8)).toEqual(['file /a.md', 'file /c.md']);
});

it('keeps two reads of one file apart: opened, closed and opened again', async () => {
  const d = device();
  await full(d);
  const news = [event(100), event(101)].map((m) => d.queue.send(m));
  const show = (on: boolean) => d.queue.tabs(on ? ['/a.md'] : []);
  show(true);
  const first = d.queue.reading('/a.md', true);
  show(false);
  show(true);
  const second = d.queue.reading('/a.md', true);
  void d.queue.send(file('/a.md', 'one'));
  await d.confirm();
  // Somebody waits, so it goes, and the second is still a click.
  expect(d.labels()[8]).toBe('file /a.md');
  first();
  show(false);
  void d.queue.send(file('/a.md', 'two'));
  second();
  await d.all();
  await Promise.all(news);
  expect(d.labels().slice(8)).toEqual(['file /a.md', 'event 100', 'event 101']);
});

it('keeps a file a clicked one when the app reads it again meanwhile', async () => {
  const d = device();
  await full(d);
  void d.queue.send(folder('/x'));
  const done = [d.queue.reading('/a.md', true), d.queue.reading('/a.md', false)];
  void d.queue.send(file('/a.md', 'one'));
  void d.queue.send(file('/a.md', 'two'));
  for (const one of done) one();
  await d.all();
  expect(d.labels().slice(8)).toEqual(['file /a.md', 'folder /x', 'file /a.md']);
});

it.each([
  ['read by itself, then clicked', [false, true]],
  ['clicked, then read by itself', [true, false]],
])('sends a file once at least when the app also %s and the tab is closed', async (_, clicks) => {
  const d = device();
  await full(d);
  d.queue.tabs(['/a.png']);
  const done = clicks.map((click) => d.queue.reading('/a.png', click));
  void d.queue.send(file('/a.png', 'one'));
  d.queue.tabs([]);
  void d.queue.send(file('/a.png', 'two'));
  for (const one of done) one();
  await d.all();
  expect(d.labels().slice(8)).toContain('file /a.png');
});

it('sends what the app read by itself also when its agent is no longer on screen', async () => {
  const d = device();
  await full(d);
  d.queue.tabs(['/a.png', '/b.png']);
  d.queue.reading('/a.png', false);
  void d.queue.send(file('/a.png'));
  d.queue.reading('/b.png', false);
  d.queue.tabs([]);
  void d.queue.send(file('/b.png'));
  await d.all();
  expect(d.labels().slice(8)).toEqual(['file /a.png', 'file /b.png']);
});

it('answers a check on the side also when the tab is closed', async () => {
  const d = device();
  await full(d);
  d.queue.tabs(['/a.md']);
  void d.queue.send({ ...file('/a.md'), requestId: 1 } as HostToWebview);
  d.queue.tabs([]);
  await d.all();
  expect(d.labels().slice(8)).toEqual(['file /a.md']);
});

it('tells news that waits together, and each part only to who may still have it', async () => {
  const d = device();
  await full(d);
  let may = true;
  const news = (m: HostToWebview, allowed = () => true) =>
    void d.queue.send(() => (allowed() ? m : null), m);
  news(moved('/r', ['/r/a']), () => may);
  news(moved('/r', ['/r/b']));
  news(moved('/r', ['/r/c']));
  news({ type: 'config:changed', revs: { settings: '1' } } as HostToWebview);
  news({ type: 'config:changed', revs: { agents: '2' } } as HostToWebview);
  may = false;
  await d.all();
  expect(d.sent.slice(8)).toEqual([
    { type: 'fsChanged', root: '/r', folders: ['/r'], dirs: ['/r/b', '/r/c'] },
    { type: 'config:changed', revs: { settings: '1', agents: '2' } },
  ]);
});

it('does not join news over an answer about the same file', async () => {
  const d = device();
  await full(d);
  for (const m of [changed('/a.md'), changed('/a.md'), file('/a.md'), changed('/a.md')])
    void d.queue.send(m);
  await d.all();
  expect(d.labels().slice(8)).toEqual(['changed /a.md', 'file /a.md', 'changed /a.md']);
});

it('sends nothing more once closed, and keeps nobody waiting', async () => {
  const d = device();
  await full(d);
  const rest = [event(100), changed('/a'), changed('/a'), folder('/x')].map((m) => d.queue.send(m));
  rest.push(d.click('/a.md'));
  d.queue.close();
  await Promise.all(rest);
  await d.all();
  await d.queue.send(event(101));
  expect(d.sent).toHaveLength(8);
});

/** The same sequence each time: mulberry32. */
function random(seed: number) {
  let a = seed;
  return (below: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}
type Delta = Extract<HostToWebview, { type: 'repoDelta' }>;
const delta = (sessionId: string, full: boolean, repos: object) =>
  ({ type: 'repoDelta', sessionId, full, repos }) as Delta;

it('does not join repository news over a whole list of the same session', async () => {
  const d = device();
  await full(d);
  const one = { head: 'x' };
  const news = [
    delta('s', false, { '/r1': one }),
    delta('s', true, { '/r2': one }),
    delta('s', false, { '/r3': one }),
    delta('s', false, { '/r4': one }),
  ];
  for (const m of news) void d.queue.send(m);
  await d.all();
  expect(d.sent.slice(8)).toEqual([
    news[0],
    news[1],
    delta('s', false, { '/r3': one, '/r4': one }),
  ]);
});

/** What an app knows after these messages, and what it was told to read again. */
function knowledge(messages: HostToWebview[]) {
  const files: Record<string, string> = {};
  const repos: Record<string, Record<string, unknown>> = {};
  const revs: Record<string, unknown> = {};
  const again = new Set<string>();
  for (const m of messages) {
    if (m.type === 'fileContent') {
      files[m.doc.path] = m.doc.content;
      again.delete(m.doc.path);
    } else if (m.type === 'fileChanged') again.add(m.path);
    else if (m.type === 'fsChanged')
      for (const dir of m.dirs ?? [`any of ${m.root}`]) again.add(dir);
    else if (m.type === 'config:changed') Object.assign(revs, m.revs);
    else if (m.type === 'repoDelta') {
      const known = m.full ? {} : (repos[m.sessionId] ?? {});
      repos[m.sessionId] = known;
      for (const [root, one] of Object.entries(m.repos)) {
        if (!m.full) again.add(`diffs of ${root}`);
        if ('removed' in one) delete known[root];
        else known[root] = one;
      }
    }
  }
  // Any folder includes the ones that were named.
  for (const one of [...again])
    if (/^\/r\d\/d\d$/.test(one) && again.has(`any of ${one.slice(0, 3)}`)) again.delete(one);
  return { files, repos, revs, again: [...again].sort() };
}

it('keeps every rule for any sequence', async () => {
  for (let seed = 1; seed <= 300; seed++) {
    const pick = random(seed);
    const d = device();
    const made: HostToWebview[] = [];
    for (let step = 0; step < 80; step++) {
      const root = `/r${pick(3)}`;
      const path = `${root}/f${pick(3)}`;
      const kinds: (() => HostToWebview)[] = [
        () => file(path, `${step}`),
        () => file(path, `${step}`),
        () => folder(root),
        () => changed(path),
        () => changed(path),
        () => moved(root, pick(4) ? [`${root}/d${pick(3)}`] : undefined),
        () => delta(`s${pick(2)}`, !pick(4), { [root]: pick(4) ? { step } : { removed: true } }),
        () => ({ type: 'config:changed', revs: { [`k${pick(3)}`]: `${step}` } }) as HostToWebview,
        () => event(step),
      ];
      const m = kinds[pick(kinds.length)]();
      made.push(m);
      if (m.type === 'fileContent') d.queue.reading(m.doc.path, pick(2) === 0);
      void d.queue.send(() => m, m);
      if (pick(3) === 0) await d.confirm(1 + pick(3));
      expect(d.waiting.length).toBeLessThanOrEqual(8);
    }
    await d.all();
    const name = `seed ${seed}`;
    expect(knowledge(d.sent), name).toEqual(knowledge(made));
    // What must arrive arrives once, and what is about the same thing in the order it was made.
    const must = (m: HostToWebview) => ['fileContent', 'dirEntries', 'error'].includes(m.type);
    const left = d.sent.filter(must);
    expect(new Set(left), name).toEqual(new Set(made.filter(must)));
    expect(left, name).toHaveLength(made.filter(must).length);
    expect(
      left.filter((m) => m.type === 'error'),
      name,
    ).toEqual(made.filter((m) => m.type === 'error'));
    for (const root of ['/r0', '/r1', '/r2'])
      for (const f of ['f0', 'f1', 'f2']) {
        const about = (m: HostToWebview) =>
          (m.type === 'fileContent' && m.doc.path === `${root}/${f}`) ||
          (m.type === 'dirEntries' && m.path === root);
        expect(left.filter(about), name).toEqual(made.filter(about));
      }
  }
});

const timed = (path: string): HostToWebview =>
  ({ ...file(path), times: { accessMs: 1, readMs: 2 } }) as HostToWebview;
const timesOf = (d: ReturnType<typeof device>, path: string) =>
  d.sent.flatMap((m) => (m.type === 'fileContent' && m.doc.path === path ? [m.times] : []));

it('says how long an answer waited, and what left before it', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'Date'] });
  try {
    const d = device();
    void d.queue.send(timed('/first.md'));
    expect(timesOf(d, '/first.md')).toEqual([{ accessMs: 1, readMs: 2, queueMs: 0, ahead: 0 }]);
    for (let i = 0; i < 6; i++) void d.queue.send(event(i));
    for (let i = 10; i < 13; i++) void d.queue.send(event(i));
    // Without a click it is only a read, which goes before the three that wait.
    void d.queue.send(timed('/a.md'));
    vi.advanceTimersByTime(250);
    await d.confirm();
    expect(timesOf(d, '/a.md')).toEqual([{ accessMs: 1, readMs: 2, queueMs: 250, ahead: 7 }]);
    await d.all();
  } finally {
    vi.useRealTimers();
  }
});

it('counts what passed an answer, but nothing this window may not have', async () => {
  const d = device();
  for (let i = 0; i < 7; i++) void d.queue.send(event(i));
  // The last look at who may have it takes these away.
  for (let i = 0; i < 3; i++) void d.queue.send(() => null, folder(`/secret${i}`));
  void d.queue.send(folder('/b'));
  void d.queue.send(timed('/a.md'));
  await d.confirm(2);
  expect(timesOf(d, '/a.md')).toMatchObject([{ ahead: 8 }]);
  await d.all();
});

it('does not count an answer whose tab was closed before it left', async () => {
  const d = device();
  await full(d);
  d.queue.tabs(['/closed.md', '/a.md']);
  void d.click('/closed.md');
  d.queue.reading('/a.md', true);
  void d.queue.send(timed('/a.md'));
  d.queue.tabs(['/a.md']);
  await d.all();
  expect(d.labels()).not.toContain('file /closed.md');
  expect(timesOf(d, '/a.md')).toMatchObject([{ ahead: 8 }]);
});

it('gives no wait to what was dropped because the other side closed the channel', async () => {
  const d = device();
  await full(d);
  const answered = d.queue.send(timed('/a.md'));
  d.waiting.shift()?.(false);
  await answered;
  await d.all();
  await d.queue.send(timed('/b.md'));
  expect(d.sent).toHaveLength(8);
});

it('adds no wait to an answer without times', () => {
  const d = device();
  void d.queue.send(file('/a.md'));
  expect(timesOf(d, '/a.md')).toEqual([undefined]);
});

it('gives news that became one message the wait of its newest', async () => {
  const d = device();
  await full(d);
  const read = (readMs: number) =>
    ({
      ...delta('s', false, { '/r': { readMs } }),
      times: { accessMs: 0, readMs },
    }) as HostToWebview;
  void d.queue.send(event(8));
  void d.queue.send(read(1));
  await d.confirm();
  expect(d.labels()[8]).toBe('event 8');
  void d.queue.send(read(2));
  await d.all();
  const told = d.sent.flatMap((m) => (m.type === 'repoDelta' ? [m.times] : []));
  expect(told).toMatchObject([{ readMs: 2, ahead: 8 }]);
});
