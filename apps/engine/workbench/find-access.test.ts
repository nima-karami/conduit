import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { FindQuery, FindReply } from '@conduit/workspace/contracts/find';
import type { SessionView } from '@conduit/workspace/contracts/server-protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { createTerminalSearch, type TerminalHistory } from './find/find-terminals';
import { createLinesHandler, type FromLinesWorker } from './find/terminal-lines-worker';
import { createHost, type WorkbenchClient } from './host';
import { hostDeps } from './host-deps.fake';

const guest: Principal = { person: 'guest', device: 'phone', via: 'client' };
let base: string;
let host: ReturnType<typeof createHost>;
/** What the engine was told to keep of each asker's Clear marks, with what it was told of agents a and b. */
let kept: [string, boolean, boolean][];
let accessChanges: (() => void)[];
/** The sessions the guest has, changed by a test while a search runs. */
let shares: Set<string>;
let logged: unknown[];

function repository(name: string, files: Record<string, string>) {
  const dir = path.join(base, name);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(dir, file), content);
  return dir;
}

beforeEach(() => {
  base = realpathSync.native(testTempDir('conduit-find-access-'));
  mkdirSync(path.join(base, 'profile'));
  shares = new Set(['a']);
  logged = [];
  kept = [];
  accessChanges = [];
});
afterEach(() => host.close());

function setup(homes: Record<string, string>, who: Principal | 'local' = guest) {
  const access: AccessCheck = {
    decide(person, _action, on) {
      if (person.person === 'nima') return { ok: true, files: 'owner' };
      return on.kind === 'session' && shares.has(on.session)
        ? { ok: true, files: 'filtered' }
        : { ok: false, error: 'no_access' };
    },
    apply: async () => ({ ok: true, value: undefined }),
    onChanged: (listener) => {
      accessChanges.push(listener);
      return () => {};
    },
  };
  const sessions = Object.entries(homes).map(
    ([id, home]): SessionView => ({
      id,
      name: id,
      agentId: 'claude',
      home,
      roots: [],
      status: 'running',
      createdAt: 1,
      lastActiveAt: 2,
      attentionReason: null,
      completions: 0,
      runtime: { generation: 1, spawn: 'live', reportedStatus: null, lastSize: null },
    }),
  );
  const write = (...entry: unknown[]) => void logged.push(entry);
  host = createHost({
    ...hostDeps(base),
    terminals: terminals(Object.keys(homes)),
    log: { info: write, warn: write, debug: write },
    access,
    machine: () => 'm',
    sessions: {
      all: () => Object.keys(homes),
      roots: (id) => (homes[id] ? [homes[id]] : []),
      space: () => null,
    },
    shown: { read: () => ({ sessions, agents: [], projects: [] }), onChanged: () => () => {} },
  });
  return host.open(who, async () => {});
}

/** A terminal for every session, each with 199 long lines that match, searched in this thread. */
function terminals(ids: string[]) {
  const history: TerminalHistory = {
    read: (id, part) => ({
      version: 1,
      part,
      segments: () => [
        {
          data: Array.from({ length: 199 }, (_, i) => `needle of ${id} ${'ü'.repeat(220)}${i}`)
            // What the whole ring holds and the current launch does not.
            .concat(part === 'all' ? ['needle of an earlier launch'] : [])
            .join('\r\n'),
          geometry: { cols: 300, rows: 24 },
        },
      ],
    }),
    live: (id) => ids.includes(id),
    saved: () => true,
    windowsPty: () => null,
    onForgotten: () => {},
    cleared: () => {},
    keepCleared: (asker, may) => void kept.push([asker, may('a'), may('b')]),
  };
  const search = createTerminalSearch({
    entry: 'worker.js',
    start: () => {
      let told: (message: FromLinesWorker) => void = () => {};
      const handle = createLinesHandler((message) => told(message));
      return {
        postMessage: (message) => void handle(message),
        on: (event: string, listener: (message: FromLinesWorker) => void) => {
          if (event === 'message') told = listener;
        },
        terminate: () => {},
      };
    },
    failed: () => {},
  });
  return { history, search };
}

const ask = (client: WorkbenchClient, request: object) =>
  client.call('find', [request]) as Promise<FindReply>;

async function all(client: WorkbenchClient, query: FindQuery) {
  let reply = await ask(client, { do: 'start', id: 's', query });
  const hits = [...reply.hits];
  while (!reply.end) {
    reply = await ask(client, { do: 'next', id: 's' });
    hits.push(...reply.hits);
  }
  return { ...reply, hits };
}

const two = () => ({
  a: repository('a', { 'mine-note.ts': 'needle of a\n' }),
  b: repository('b', { 'theirs-note.ts': 'needle of b\n' }),
});

it.each([
  ['files', 'note'],
  ['text', 'needle'],
] as const)('a guest without agent b gets nothing of b: %s', async (kind, term) => {
  const client = setup(two());
  const found = await all(client, { kind, term });
  expect(found.hits.map((hit) => hit.session)).toEqual(['a']);
  expect(JSON.stringify(found)).not.toContain('theirs');
  expect(found).toMatchObject({ end: 'all', skipped: 0 });
});

it('a guest without agent b gets nothing of its terminal', async () => {
  const client = setup(two());
  const found = await all(client, { kind: 'terminal', term: 'needle' });
  expect(found.hits).toHaveLength(199);
  expect(new Set(found.hits.map((hit) => hit.session))).toEqual(new Set(['a']));
  expect(await all(client, { kind: 'terminal', term: 'needle', session: 'b' })).toMatchObject({
    hits: [],
    end: 'all',
    skipped: 0,
  });
});

it.each(['files', 'text', 'terminal'] as const)(
  'naming agent b gives nothing of it: %s',
  async (kind) => {
    const client = setup(two());
    const found = await all(client, { kind, term: 'n', session: 'b' });
    expect(found).toMatchObject({ hits: [], end: 'all', skipped: 0 });
  },
);

it("drops a person's Clear mark where they lose the agent", async () => {
  shares = new Set(['a', 'b']);
  const client = setup(two());
  await client.post({ type: 'term:cleared', sessionId: 'b' });
  shares.delete('b');
  for (const changed of accessChanges) changed();
  expect(kept).toEqual([['from:guest', true, false]]);
});

it('the owner of this computer gets both', async () => {
  const client = setup(two(), 'local');
  const found = await all(client, { kind: 'text', term: 'needle' });
  expect(found.hits.map((hit) => hit.session).sort()).toEqual(['a', 'b']);
});

it('a link that leads out of a shared folder shows nothing', async () => {
  const homes = two();
  try {
    symlinkSync(path.join(homes.b, 'theirs-note.ts'), path.join(homes.a, 'link-note.ts'), 'file');
  } catch {
    // Windows needs a privilege to make one.
    return;
  }
  const client = setup(homes);
  for (const kind of ['files', 'text'] as const) {
    const found = await all(client, { kind, term: kind === 'files' ? 'note' : 'needle' });
    expect(JSON.stringify(found)).not.toContain('link-note');
  }
});

it.each([
  ['files', 'long'],
  ['text', 'needle'],
  ['terminal', 'needle'],
] as const)('access taken away between two parts ends what came of it: %s', async (kind, term) => {
  const many = (name: string) =>
    Object.fromEntries(
      Array.from({ length: 180 }, (_, i) => [
        `${name}-long-${'x'.repeat(150)}-${i}.ts`,
        `needle ${'y'.repeat(220)}\n`,
      ]),
    );
  const homes = { a: repository('a', many('a')), b: repository('b', many('b')) };
  shares = new Set(['a', 'b']);
  const client = setup(homes);
  let reply = await ask(client, { do: 'start', id: 's', query: { kind, term } });
  while (!reply.hits.length && !reply.end) reply = await ask(client, { do: 'next', id: 's' });
  expect(reply.hits.length).toBeGreaterThan(0);
  shares.delete('b');
  const later: string[] = [];
  while (!reply.end) {
    reply = await ask(client, { do: 'next', id: 's' });
    later.push(...reply.hits.map((hit) => hit.session));
  }
  expect(later.length).toBeGreaterThan(0);
  expect(later).not.toContain('b');
});

it('gives only the owner of this computer what a live terminal holds of earlier launches', async () => {
  const query = { kind: 'terminal', term: 'earlier launch' } as const;
  expect((await all(setup(two()), query)).hits).toEqual([]);
  host.close();
  expect((await all(setup(two(), 'local'), query)).hits).toHaveLength(2);
});

it('writes no term, line or path where this computer keeps logs', async () => {
  const homes = two();
  const output = vi.spyOn(process.stderr, 'write');
  const client = setup(homes);
  await all(client, { kind: 'text', term: 'needle-secret-term' });
  await all(client, { kind: 'text', term: '(needle-bad', regex: true });
  await expect(
    ask(client, { do: 'start', id: 'x', query: { kind: 'text', term: 'needle-bad', nope: 1 } }),
  ).rejects.toThrow('Invalid workbench arguments');
  const written = JSON.stringify([logged, output.mock.calls]);
  output.mockRestore();
  expect(written).not.toMatch(/needle|theirs|mine-note/);
});

it('runs one file or text search of a person at a time, across windows', async () => {
  const homes = two();
  setup(homes, 'local');
  const phone: Principal = { ...guest, device: 'other' };
  const first = host.open(guest, async () => {});
  const second = host.open(phone, async () => {});
  const query = { kind: 'files', term: 'note' } as const;
  const started = ask(first, { do: 'start', id: 'one', query });
  const other = ask(second, { do: 'start', id: 'two', query });
  expect(await started).toMatchObject({ hits: [], end: 'stopped' });
  expect(await other).not.toMatchObject({ end: 'stopped' });
  // Someone else's search goes on.
  const mine = host.open('local', async () => {});
  const again = ask(second, { do: 'start', id: 'three', query });
  await ask(mine, { do: 'start', id: 'four', query });
  expect(await again).not.toMatchObject({ end: 'stopped' });
});
