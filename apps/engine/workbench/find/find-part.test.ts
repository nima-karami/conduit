import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FIND_LIMITS, type FindQuery, type FindReply } from '@conduit/workspace/contracts/find';
import type { SessionView } from '@conduit/workspace/contracts/server-protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import type { ProjectSources } from '../project-part';
import { createFindPart, type FindPartDeps } from './find-part';

/** A file named `slow…` takes a while to read. */
vi.mock('../../../../packages/workspace/files/open-regular', async (load) => {
  const real = await load<typeof import('../../../../packages/workspace/files/open-regular')>();
  return {
    ...real,
    async readRegular(file: string) {
      if (file.includes('/slow')) await new Promise((resolve) => setTimeout(resolve, 100));
      return real.readRegular(file);
    },
  };
});

let base: string;
beforeEach(() => {
  base = realpathSync.native(testTempDir('conduit-find-part-'));
});
afterEach(() => vi.useRealTimers());

function folder(name: string, files: Record<string, string>) {
  const root = path.join(base, name).replaceAll('\\', '/');
  mkdirSync(root, { recursive: true });
  for (const [file, content] of Object.entries(files)) writeFileSync(`${root}/${file}`, content);
  return root;
}

function view(id: string, home: string, roots: string[] = []): SessionView {
  return {
    id,
    name: id,
    agentId: 'claude',
    home,
    roots,
    status: 'running',
    createdAt: 1,
    lastActiveAt: 2,
    attentionReason: null,
    completions: 0,
    runtime: { generation: 1, spawn: 'live', reportedStatus: null, lastSize: null },
  };
}

function setup(sessions: SessionView[], listing?: ProjectSources['listing'], ms?: number) {
  const list = vi.fn<ProjectSources['listing']>(
    listing ??
      (async (root) => {
        const { readdirSync } = await import('node:fs');
        const files = readdirSync(root).map((rel) => ({ rel, abs: `${root}/${rel}` }));
        return { files, capped: false, repoSet: null, covered: [] };
      }),
  );
  const warn = vi.fn();
  const deps: FindPartDeps = {
    scope: {
      owner: true,
      roots: () => [base],
      allow: () => true,
      emit: () => {},
    },
    sessions: () => sessions,
    may: () => true,
    sources: () => ({ ready: () => null, listing: list }),
    warn,
    ms,
  };
  const part = createFindPart(deps);
  const ask = (request: object) =>
    part.call('find', [request], null as never) as Promise<FindReply>;
  const start = (query: FindQuery, id = 's') => ask({ do: 'start', id, query });
  const all = async (query: FindQuery) => {
    let reply = await start(query);
    const replies = [reply];
    while (!reply.end) {
      reply = await ask({ do: 'next', id: 's' });
      replies.push(reply);
    }
    return { ...reply, hits: replies.flatMap((r) => r.hits), replies };
  };
  return { part, ask, start, all, list, warn, deps };
}

it('answers the best names first, each file once though two folders hold it', async () => {
  const root = folder('a', { 'the-note.ts': '', 'note.ts': '', 'other.ts': '' });
  const { all, list } = setup([view('a', root), view('b', root)]);
  const found = await all({ kind: 'files', term: 'note' });
  expect(found.hits.map((hit) => hit.kind === 'files' && hit.rel)).toEqual([
    'note.ts',
    'the-note.ts',
  ]);
  expect(found.end).toBe('all');
  expect(list).toHaveBeenCalledTimes(1);
});

it('gives the line, its number and where the match is', async () => {
  const root = folder('a', { 'a.txt': 'one\n  a needle here\n', 'needle.txt': 'nothing\n' });
  const { all } = setup([view('a', root)]);
  expect((await all({ kind: 'text', term: 'needle' })).hits).toEqual([
    {
      kind: 'text',
      session: 'a',
      root,
      path: `${root}/a.txt`,
      rel: 'a.txt',
      line: 2,
      text: 'a needle here',
      at: [2, 8],
      column: 5,
    },
  ]);
});

it('a bad expression ends as invalid', async () => {
  const { all, list } = setup([view('a', folder('a', {}))]);
  expect(await all({ kind: 'text', term: '(', regex: true })).toMatchObject({
    hits: [],
    end: 'invalid',
  });
  expect(list).not.toHaveBeenCalled();
});

it('leaves out a hit that alone is larger than one answer, and says that there is more', async () => {
  const limits = FIND_LIMITS as { part: number };
  const { part } = limits;
  const long = `needle-${'n'.repeat(200)}`;
  const { all } = setup([view('a', folder('a', { needle: '', [long]: '' }))]);
  limits.part = 500;
  try {
    const found = await all({ kind: 'files', term: 'needle' });
    expect(found.hits.map((hit) => hit.kind === 'files' && hit.rel)).toEqual(['needle']);
    expect(found.end).toBe('limit');
  } finally {
    limits.part = part;
  }
});

it('takes at most 200 of a folder and says that there is more', async () => {
  const root = folder('a', { 'a.txt': 'x\n'.repeat(150), 'b.txt': 'x\n'.repeat(150) });
  const { all } = setup([view('a', root)]);
  const found = await all({ kind: 'text', term: 'x' });
  expect(found.hits).toHaveLength(FIND_LIMITS.place);
  expect(found.end).toBe('limit');
});

it('takes at most 1000 in all, in answers of at most 64 KB', async () => {
  const roots = Array.from({ length: 6 }, (_, i) =>
    folder(`f${i}`, { 'a.txt': `x${'ü'.repeat(200)}\n`.repeat(200) }),
  );
  const { all } = setup(roots.map((root, i) => view(`s${i}`, root)));
  const found = await all({ kind: 'text', term: 'x' });
  expect(found.hits).toHaveLength(FIND_LIMITS.all);
  expect(found.end).toBe('limit');
  expect(found.replies.length).toBeGreaterThan(5);
  for (const reply of found.replies)
    expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThanOrEqual(FIND_LIMITS.part);
});

it('goes through every folder for file names, and keeps the best 1000 that wait', async () => {
  const weak = Object.fromEntries(
    Array.from({ length: FIND_LIMITS.place }, (_, i) => [`a-needle-${i}.ts`, '']),
  );
  const roots = Array.from({ length: 8 }, (_, i) => folder(`f${i}`, weak));
  const last = folder('z', { needle: '' });
  const { start, ask, deps } = setup(
    [...roots, last].map((root, i) => view(`s${i}`, root)),
    undefined,
    60_000,
  );
  const running = new Map<string, () => void>();
  deps.folderSearches = running;
  const first = await start({ kind: 'files', term: 'needle' });
  // A search that has ended by itself leaves: every folder is searched before the rest is asked for.
  await vi.waitFor(() => expect(running.size).toBe(0), { timeout: 30_000 });
  let reply = first;
  const rest = [];
  while (!reply.end) {
    reply = await ask({ do: 'next', id: 's' });
    rest.push(...reply.hits);
  }
  const scores = rest.map((hit) => (hit.kind === 'files' ? hit.score : 0));
  expect(rest[0]).toMatchObject({ rel: 'needle' });
  expect(scores).toEqual([...scores].sort((a, b) => b - a));
  expect(rest).toHaveLength(FIND_LIMITS.all);
  expect(reply.end).toBe('limit');
});

/**
 * A folder, one inside it that another agent has, and others around them. Nothing but the first folder is listed
 * before the first answer, so what the other two find waits together.
 */
async function nested(outerFiles: Record<string, string>, before: Record<string, string>[]) {
  const first = folder('first', { needle: '' });
  const others = before.map((files, i) => folder(`before${i}`, files));
  const outer = folder('outer', {});
  const inner = folder('outer/inner', { 'xnxexexdxlxe.ts': '' });
  const last = folder('last', {});
  for (const [file, content] of Object.entries(outerFiles))
    writeFileSync(`${outer}/${file}`, content);
  const gate = Promise.withResolvers<void>();
  const reachedLast = Promise.withResolvers<void>();
  const { start, ask, deps } = setup(
    [first, ...others, outer, inner, last].map((root, i) => view(`s${i}`, root)),
    async (root) => {
      const { readdirSync } = await import('node:fs');
      if (root !== first) await gate.promise;
      // The inner folder comes once the outer one is done with.
      if (root === inner) await reachedLast.promise;
      if (root === last) reachedLast.resolve();
      const names =
        root === outer ? [...Object.keys(outerFiles), 'inner/xnxexexdxlxe.ts'] : readdirSync(root);
      const files = names.map((rel) => ({ rel: String(rel), abs: `${root}/${rel}` }));
      return { files, capped: false, repoSet: null, covered: [] };
    },
    60_000,
  );
  const running = new Map<string, () => void>();
  deps.folderSearches = running;
  let reply = await start({ kind: 'files', term: 'needle' });
  gate.resolve();
  await vi.waitFor(() => expect(running.size).toBe(0), { timeout: 30_000 });
  const rest = [];
  while (!reply.end) {
    reply = await ask({ do: 'next', id: 's' });
    rest.push(...reply.hits);
  }
  return { rest, inner };
}

const inside = (rest: FindReply['hits']) =>
  rest.filter((hit) => hit.kind === 'files' && hit.path.endsWith('/xnxexexdxlxe.ts'));

it('gives a file of two folders with the better of its two scores', async () => {
  const { rest, inner } = await nested({}, []);
  expect(inside(rest)).toMatchObject([{ root: inner, rel: 'xnxexexdxlxe.ts' }]);
});

it('takes a file again that was left out of the best 1000 and then scores better', async () => {
  // Names that score between the two: longer than the file's name in the inner folder, and in the basename, unlike
  // its path from the outer one.
  const between = Object.fromEntries(
    Array.from({ length: FIND_LIMITS.place }, (_, i) => [`xnxexexdxlxe-${100 + i}.ts`, '']),
  );
  const { rest, inner } = await nested({}, Array(5).fill(between));
  expect(rest).toHaveLength(FIND_LIMITS.all);
  expect(inside(rest)).toMatchObject([{ root: inner }]);
});

it('looks at two folders at a time', async () => {
  let running = 0;
  let most = 0;
  const { all } = setup(
    Array.from({ length: 5 }, (_, i) => view(`s${i}`, folder(`f${i}`, {}))),
    async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 20));
      running -= 1;
      return { files: [], capped: false, repoSet: null, covered: [] };
    },
  );
  await all({ kind: 'files', term: 'x' });
  expect(most).toBe(2);
});

it('a folder that cannot be listed is counted, without what went wrong in the log', async () => {
  const { all, warn } = setup([view('a', folder('a', {}))], async () => {
    throw new Error('ENOENT /private/needle');
  });
  expect(await all({ kind: 'files', term: 'x' })).toMatchObject({ skipped: 1, end: 'all' });
  expect(JSON.stringify(warn.mock.calls)).not.toContain('needle');
});

it('a new search ends the one before, also for who waits for it', async () => {
  const { start, ask } = setup([view('a', folder('a', {}))], () => new Promise(() => {}));
  await start({ kind: 'files', term: 'x' }, 'one');
  const waiting = ask({ do: 'next', id: 'one' });
  const second = start({ kind: 'files', term: 'y' }, 'two');
  expect(await waiting).toEqual({ hits: [], end: 'stopped', skipped: 0 });
  expect((await second).end).toBeUndefined();
  expect(await ask({ do: 'next', id: 'one' })).toMatchObject({ end: 'stopped' });
});

it('stop and the end of the window end a search', async () => {
  const { start, ask, part } = setup([view('a', folder('a', {}))], () => new Promise(() => {}));
  await start({ kind: 'files', term: 'x' }, 'one');
  const waiting = ask({ do: 'next', id: 'one' });
  await ask({ do: 'stop', id: 'one' });
  expect((await waiting).end).toBe('stopped');
  await start({ kind: 'files', term: 'x' }, 'two');
  const other = ask({ do: 'next', id: 'two' });
  part.close();
  expect((await other).end).toBe('stopped');
});

it('a search that takes longer than 3 s ends as out of time', async () => {
  vi.useFakeTimers();
  const { start, ask } = setup([view('a', folder('a', {}))], () => new Promise(() => {}));
  const first = start({ kind: 'files', term: 'x' });
  await vi.advanceTimersByTimeAsync(250);
  expect((await first).end).toBeUndefined();
  await vi.advanceTimersByTimeAsync(FIND_LIMITS.ms);
  expect((await ask({ do: 'next', id: 's' })).end).toBe('time');
});

it('never lists a folder of a session whose files may not be read', async () => {
  const roots = [folder('a', {}), folder('b', {})];
  const { all, list, deps } = setup([view('a', roots[0]), view('b', roots[1])]);
  deps.may = (_action, id) => id === 'a';
  await all({ kind: 'files', term: 'x' });
  expect(list.mock.calls).toEqual([[roots[0]]]);
});

it('counts a folder that failed only for who may still read it', async () => {
  let may = true;
  const { all, deps } = setup([view('a', folder('a', {}))], async () => {
    may = false;
    throw new Error('gone');
  });
  deps.may = () => may;
  expect(await all({ kind: 'files', term: 'x' })).toMatchObject({ skipped: 0 });
});

it('stops reading folders at 1000 hits and still answers what is queued', async () => {
  const roots = Array.from({ length: 12 }, (_, i) =>
    folder(`g${i}`, { 'a.txt': 'x\n'.repeat(200) }),
  );
  const { all, list } = setup(roots.map((root, i) => view(`s${i}`, root)));
  const found = await all({ kind: 'text', term: 'x' });
  expect(found.hits).toHaveLength(FIND_LIMITS.all);
  expect(found.end).toBe('limit');
  // Five folders hold 1000 lines, and another may already be under way.
  expect(list.mock.calls.length).toBeLessThanOrEqual(6);
});

it('makes no further answer with hits until the one before has left', async () => {
  const many = Object.fromEntries(
    Array.from({ length: 180 }, (_, i) => [`note-${'x'.repeat(200)}-${i}.ts`, '']),
  );
  const { part, ask } = setup([view('a', folder('a', many))]);
  let leave = () => {};
  const holds = vi.fn();
  const outbound = {
    holds,
    sent: new Promise<void>((resolve) => {
      leave = resolve;
    }),
  };
  const first = await (part.call(
    'find',
    [{ do: 'start', id: 's', query: { kind: 'files', term: 'note' } }],
    null as never,
    undefined,
    outbound,
  ) as Promise<FindReply>);
  expect(first.hits.length).toBeGreaterThan(0);
  expect(holds).toHaveBeenCalledExactlyOnceWith([{ session: 'a', action: 'files.read' }]);
  const next = vi.fn();
  void ask({ do: 'next', id: 's' }).then(next);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(next).not.toHaveBeenCalled();
  leave();
  await vi.waitFor(() => expect(next).toHaveBeenCalled());
});

it('a plain search that runs out of time answers what it has found, in every folder', async () => {
  const many = (name: string) =>
    folder(name, {
      'first.ts': 'needle\n',
      ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`slow-${i}.ts`, 'other\n'])),
    });
  const listed: ProjectSources['listing'] = async (root) => {
    const names = ['first.ts', ...Array.from({ length: 40 }, (_, i) => `slow-${i}.ts`)];
    const files = names.map((rel) => ({ rel, abs: `${root}/${rel}` }));
    return { files, capped: false, repoSet: null, covered: [] };
  };
  const { all } = setup([view('a', many('a')), view('b', many('b'))], listed, 1000);
  const found = await all({ kind: 'text', term: 'needle' });
  expect(found.hits.map((hit) => hit.session).sort()).toEqual(['a', 'b']);
  expect(found.end).toBe('time');
});

it('answers every match of one long line, however far apart', async () => {
  const gap = 'x'.repeat(1000);
  const { all } = setup([view('a', folder('a', { 'a.ts': `${gap}needle${gap}needle${gap}\n` }))]);
  const found = await all({ kind: 'text', term: 'needle' });
  expect(found.hits.map((hit) => hit.kind === 'text' && hit.column)).toEqual([1001, 2007]);
});

it('counts a search that fails as a whole as skipped, without saying what failed', async () => {
  const { all, deps, warn } = setup([view('a', folder('a', {}))]);
  deps.sources = () => ({
    ready: () => Promise.reject(new Error('secret-path')),
    listing: async () => ({ files: [], capped: false, repoSet: null, covered: [] }),
  });
  expect(await all({ kind: 'text', term: 'needle' })).toMatchObject({ hits: [], skipped: 1 });
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
});

it('counts an expression that could not be run as skipped', async () => {
  // Outside the built engine there is no worker to run it in.
  const { all } = setup([view('a', folder('a', { 'a.ts': 'needle\n' }))]);
  const found = await all({ kind: 'text', term: 'need.e', regex: true });
  expect(found).toMatchObject({ hits: [], skipped: 1 });
});

it('finds a long term far along a very long line, and ends as done', async () => {
  const term = 'n'.repeat(1000);
  const { all } = setup([view('a', folder('a', { 'a.ts': `${'x'.repeat(100_000)}${term}\n` }))]);
  const found = await all({ kind: 'text', term });
  expect(found).toMatchObject({ end: 'all' });
  expect(found.hits).toHaveLength(1);
});
