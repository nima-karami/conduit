import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Session } from '@conduit/workspace/types';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { repository } from '../git/repository';
import { createWindowSearch } from './window-search';

const workers = vi.hoisted(() => ({ made: 0, alive: 0, most: 0 }));
const searched = vi.hoisted((): string[] => []);
const answers = vi.hoisted((): ((result: object) => void)[] => []);
vi.mock('node:worker_threads', () => ({
  Worker: class {
    constructor(_file: string, { workerData }: { workerData: { root: string } }) {
      searched.push(workerData.root);
      workers.made++;
      workers.most = Math.max(workers.most, ++workers.alive);
    }
    on(event: string, listener: (result: object) => void) {
      if (event === 'message') answers.push(listener);
    }
    async terminate() {
      workers.alive--;
    }
  },
}));

function open(roots: string[], person?: string) {
  const sessions = roots.map(
    (home, i): Session => ({
      id: `s${i}`,
      name: 's',
      home,
      roots: [],
      agentId: 'a',
      status: 'running',
      createdAt: 0,
      lastActiveAt: 0,
    }),
  );
  const emit = vi.fn();
  const search = createWindowSearch({
    owner: true,
    person,
    roots: () => roots,
    allow: () => true,
    emit,
    locate: repository,
    sessions: () => sessions,
    setRepos: () => true,
    onReposChanged: vi.fn(),
    onWatchedPath: vi.fn(),
    lostFolders: vi.fn(),
    rootReady: vi.fn(),
    setLiveRoots: vi.fn(),
    suspect: vi.fn(),
    warn: vi.fn(),
  });
  const ask = () =>
    sessions.map(({ id, home }, requestId) =>
      search.post({
        type: 'contentSearch',
        root: home,
        sessionId: id,
        requestId,
        query: { text: 'a{2}', regex: true },
      }),
    );
  return { search, ask, emit };
}

const folders = (count: number) =>
  Array.from({ length: count }, (_, i) => {
    const root = path.join(testTempDir('conduit-pool-'), `${i}`);
    mkdirSync(root);
    writeFileSync(path.join(root, 'a.txt'), 'aaaa');
    return root;
  });
type Client = ReturnType<typeof open>;
const TOO_MANY = 'Too many searches are running.';
const refused = ({ emit }: Client) => emit.mock.calls.filter(([m]) => m.error === TOO_MANY).length;
let clients: Client[];
beforeEach(() => {
  Object.assign(workers, { made: 0, alive: 0, most: 0 });
  clients = [];
  answers.length = 0;
  searched.length = 0;
});
afterEach(async () => {
  for (const { search } of clients) search.close();
  await vi.waitFor(() => expect(workers.alive).toBe(0));
});

it('leaves room for others while one person searches from many devices', async () => {
  const roots = folders(1);
  clients = [1, 2, 3, 4].map(() => open(roots, 'ben'));
  const asked = clients.flatMap(({ ask }) => ask());
  await vi.waitFor(() => expect(clients.reduce((n, c) => n + refused(c), 0)).toBe(1));
  expect(workers.made).toBe(1);
  const here = open(roots);
  clients.push(here);
  void here.ask();
  await vi.waitFor(() => expect(workers.made).toBe(2));
  expect(workers.most).toBe(2);
  await Promise.all(asked);
});

it('lets separate Desktop windows search concurrently', async () => {
  const roots = folders(2);
  clients = roots.map((root) => open([root]));
  const requested = clients.flatMap(({ ask }) => ask());
  await vi.waitFor(() => expect(workers.alive).toBe(2));
  for (const answer of answers.splice(0)) answer({ files: [], truncated: false });
  await Promise.all(requested);
  for (const { emit } of clients)
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'contentSearchResults', error: undefined }),
    );
});

it('gives the worker of those elsewhere to each person in turn', async () => {
  const [one, two, three, four] = folders(4);
  const reached = () => new Promise((resolve) => setTimeout(resolve, 200));
  const asked: Promise<unknown>[] = [];
  for (const [root, who] of [
    [one, 'ben'],
    [two, 'ben'],
    [three, 'eva'],
    [four, 'zoe'],
  ]) {
    const client = open([root], who);
    clients.push(client);
    asked.push(...client.ask().map((asking) => Promise.resolve(asking)));
    await reached();
  }
  expect(searched).toEqual([one]);
  answers[0]({ files: [], truncated: false });
  await vi.waitFor(() => expect(searched).toEqual([one, three]));
  answers[1]({ files: [], truncated: false });
  await vi.waitFor(() => expect(searched).toEqual([one, three, two]));
  expect(workers.most).toBe(1);
  await Promise.all(asked);
});

it('searches all folders of a large project, one after the other', async () => {
  const roots = folders(5);
  const client = open(roots, 'ben');
  clients = [client];
  const asked = client.ask();
  for (let i = 1; i <= roots.length; i++) {
    await vi.waitFor(() => expect(workers.made).toBe(i));
    answers.shift()?.({ files: [], truncated: false });
  }
  await Promise.all(asked);
  expect(client.emit.mock.calls.map(([m]) => m.error)).toEqual(roots.map(() => undefined));
  expect(workers.most).toBe(1);
});

it('holds everyone elsewhere to one at a time, and refuses more than may wait', async () => {
  const roots = folders(1);
  clients = Array.from({ length: 10 }, (_, i) => open(roots, `person ${i}`));
  const asked = clients.flatMap(({ ask }) => ask());
  await vi.waitFor(() => expect(clients.reduce((n, c) => n + refused(c), 0)).toBe(1));
  expect(workers.most).toBe(1);
  await Promise.all(asked);
});
