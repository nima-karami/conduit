import type { HostToWebview } from '@conduit/workspace/protocol';
import { expect, it } from 'vitest';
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
  };
}
/** Eight under way. */
async function full(d: ReturnType<typeof device>) {
  for (let i = 0; i < 8; i++) void d.queue.send(event(i));
  await d.settle();
  expect(d.sent).toHaveLength(8);
}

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
