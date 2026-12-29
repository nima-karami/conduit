import type { ServerEventEnvelope } from '@conduit/workspace/contracts/server-protocol';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { expect, it, vi } from 'vitest';
import { SERVER_DOWN_MESSAGE } from './server-calls';
import { ServerCallError, type ServerClient } from './server-client';
import { createWorkbenchClient } from './workbench-client';

type Event = Pick<ServerEventEnvelope, 'type' | 'data'>;

function setup() {
  const connections: ReturnType<typeof connection>[] = [];
  const delivered: [number, HostToWebview][] = [];
  const repos = vi.fn();
  const failed = vi.fn();
  let folders = ['/kept'];
  let refused: Error | null = null;
  let refusedPost: Error | null = null;
  let ready: () => Promise<unknown> = async () => {};
  function connection() {
    const closed: (() => void)[] = [];
    let event = (_e: Event) => {};
    const call = vi.fn(
      async (method: string, params: unknown): Promise<unknown> => ({
        method,
        params,
      }),
    );
    const server = {
      call,
      open: vi.fn(async () => {}),
      subscribe: vi.fn(async (h: { event(e: Event): void }) => {
        event = h.event;
      }),
      onClose: (cb: () => void) => closed.push(cb),
      close: vi.fn(),
    };
    return {
      call,
      server,
      drop: () => closed.map((cb) => cb()),
      event: (type: string, data: unknown) => event({ type, data } as Event),
      asked: () => call.mock.calls.map(([method, params]) => [method, params]),
      methods: () => call.mock.calls.map(([method]) => method),
    };
  }
  const client = createWorkbenchClient({
    whenReady: () => ready(),
    connect: () => {
      const c = connection();
      if (refused) c.server.subscribe.mockRejectedValueOnce(refused);
      refused = null;
      const answer = c.call.getMockImplementation();
      const error = refusedPost;
      refusedPost = null;
      let failed = false;
      if (error)
        c.call.mockImplementation(async (...asked) => {
          if (asked[0] !== 'workbench.post' || failed) return answer?.(...asked);
          failed = true;
          throw error;
        });
      connections.push(c);
      return c.server as unknown as ServerClient;
    },
    folders: () => folders,
    deliver: (window, message) => delivered.push([window, message]),
    repos,
    failed,
  });
  return {
    client,
    connections,
    delivered,
    repos,
    failed,
    remember: (next: string[]) => {
      folders = next;
    },
    /** The first post on the next connection fails. */
    refusePost: (error: Error) => {
      refusedPost = error;
    },
    refuseSubscribe: (error: Error) => {
      refused = error;
    },
    up: () => {
      ready = async () => {};
    },
    wait: (until: Promise<void>) => {
      ready = () => until;
    },
    down: (error: Error) => {
      ready = async () => Promise.reject(error);
    },
  };
}
const gone = new ServerCallError('disconnected', 'The background service is gone');
const settled = () => new Promise((r) => setImmediate(r));

it('opens a window once on a connection of its own, with the folders Desktop remembers', async () => {
  const t = setup();
  await Promise.all([1, 2].map(() => t.client.call(1, 'folders.recent', [])));
  expect(t.connections).toHaveLength(1);
  const [c] = t.connections;
  expect(c.server.subscribe).toHaveBeenCalledWith(
    expect.anything(),
    expect.any(Number),
    'workbench',
  );
  expect(c.methods()).toEqual(['workbench.open', 'workbench.call', 'workbench.call']);
  expect(c.asked()[0][1]).toEqual({ client: '1', folders: ['/kept'] });
  expect(c.asked()[1][1]).toEqual({ client: '1', call: 'folders.recent', args: [] });
});

it('tells every open window about a folder remembered since', async () => {
  const t = setup();
  await t.client.call(1, 'folders.recent', []);
  t.remember(['/kept', '/new']);
  t.client.foldersChanged();
  await settled();
  expect(t.connections[0].asked().at(-1)).toEqual([
    'workbench.open',
    { client: '1', folders: ['/kept', '/new'] },
  ]);
});

it('closes a window it opened and leaves others alone', async () => {
  const t = setup();
  t.client.close(2);
  await t.client.call(1, 'folders.recent', []);
  t.client.close(1);
  await settled();
  expect(t.connections[0].methods()).toEqual([
    'workbench.open',
    'workbench.call',
    'workbench.close',
  ]);
});

it('gives a window its messages, and joins the parts of a large one', async () => {
  const t = setup();
  await t.client.call(1, 'folders.recent', []);
  const [c] = t.connections;
  const message = (text: string): HostToWebview => ({ type: 'error', message: text });
  const [a, b] = [JSON.stringify(message('for one')), JSON.stringify(message('for two'))];
  c.event('workbench.message', { client: '1', message: message('small') });
  c.event('workbench.part', { client: '1', id: 'a', more: true, body: a.slice(0, 9) });
  c.event('workbench.part', { client: '2', id: 'b', more: true, body: b.slice(0, 5) });
  c.event('workbench.part', { client: '1', id: 'a', more: false, body: a.slice(9) });
  c.event('workbench.part', { client: '2', id: 'b', more: false, body: b.slice(5) });
  expect(t.delivered).toEqual([
    [1, message('small')],
    [1, message('for one')],
    [2, message('for two')],
  ]);
});

it('watches a window its files again after a restart, and has them read again', async () => {
  const t = setup();
  await t.client.post(1, { type: 'watchFiles', paths: ['/a', '/b'] });
  expect(t.delivered).toEqual([]);
  t.connections[0].drop();
  t.client.reconnected();
  await settled();
  expect(t.connections[1].asked()).toEqual([
    ['workbench.open', { client: '1', folders: ['/kept'] }],
    ['workbench.post', { client: '1', message: { type: 'watchFiles', paths: ['/a', '/b'] } }],
  ]);
  expect(t.delivered).toEqual([
    [1, { type: 'fileChanged', path: '/a' }],
    [1, { type: 'fileChanged', path: '/b' }],
  ]);
});

it('watches the files of a window when it is opened again after one of its messages failed', async () => {
  const t = setup();
  await t.client.post(1, { type: 'watchFiles', paths: ['/a'] });
  t.connections[0].drop();
  t.refusePost(gone);
  await expect(t.client.call(1, 'folders.recent', [])).rejects.toThrow('gone');
  // The connection itself is fine, so the window is opened on it once more.
  t.connections[1].call.mockClear();
  await t.client.call(1, 'folders.recent', []);
  expect(t.connections).toHaveLength(2);
  expect(t.connections[1].asked()).toContainEqual([
    'workbench.post',
    { client: '1', message: { type: 'watchFiles', paths: ['/a'] } },
  ]);
});

it('never joins parts from before a restart to those after it', async () => {
  const t = setup();
  await t.client.call(1, 'folders.recent', []);
  t.connections[0].event('workbench.part', { client: '1', id: 'a', more: true, body: '{"type":' });
  t.connections[0].drop();
  await t.client.call(1, 'folders.recent', []);
  const whole = '{"type":"error","message":"x"}';
  t.connections[1].event('workbench.part', { client: '1', id: 'a', more: false, body: whole });
  expect(t.delivered).toEqual([[1, { type: 'error', message: 'x' }]]);
});

it('opens nothing after a restart when no window ever used it', async () => {
  const t = setup();
  t.client.reconnected();
  await settled();
  expect(t.connections).toHaveLength(0);
});

it('watches nothing for a minimized window, and its latest files once it is back', async () => {
  const t = setup();
  const watch = (paths: string[]) => t.client.post(1, { type: 'watchFiles', paths });
  await watch(['/a']);
  t.client.suspend(1, true);
  await settled();
  await watch(['/b']);
  t.client.suspend(1, false);
  await settled();
  const sent = t.connections[0].asked().flatMap(([m, p]) => (m === 'workbench.post' ? [p] : []));
  expect(sent.map((p) => (p as { message: { paths: string[] } }).message.paths)).toEqual([
    ['/a'],
    [],
    [],
    ['/b'],
  ]);
});

it('says what it can while the engine is away', async () => {
  const t = setup();
  t.down(gone);
  expect(await t.client.folders(1, 'folders.list', [])).toEqual({ ok: false, error: 'offline' });
  expect(await t.client.change(1, 'fsMutate', [])).toEqual({
    ok: false,
    error: SERVER_DOWN_MESSAGE,
  });
  await t.client.post(1, { type: 'readFile', path: '/a.ts' });
  await t.client.post(1, { type: 'md:image', requestId: 4, path: '/a.png' });
  await t.client.post(1, { type: 'html:canPreview', requestId: 'p', path: '/a.html' });
  expect(await t.client.preview({ token: 't', segments: ['a'] })).toMatchObject({ status: 500 });
  expect(t.delivered).toMatchObject([
    [1, { type: 'fileContent', doc: { path: '/a.ts', error: SERVER_DOWN_MESSAGE } }],
    [1, { type: 'md:imageResult', requestId: 4, error: SERVER_DOWN_MESSAGE }],
    [1, { type: 'html:canPreviewResult', requestId: 'p', result: { ok: false } }],
  ]);
  // A folder is asked for again once the engine is back.
  await t.client.post(1, { type: 'readDir', path: '/a' });
  expect(t.delivered).toHaveLength(3);
});

it('lets a fault of its own through', async () => {
  const t = setup();
  t.down(new ServerCallError('invalid', 'bug'));
  await expect(t.client.folders(1, 'folders.list', [])).rejects.toThrow('bug');
  await expect(t.client.change(1, 'fsMutate', [])).rejects.toThrow('bug');
  await expect(t.client.post(1, { type: 'readFile', path: '/a' })).rejects.toThrow('bug');
});

it('lets go of a connection it could not subscribe on', async () => {
  const t = setup();
  t.refuseSubscribe(gone);
  await expect(t.client.call(1, 'folders.recent', [])).rejects.toThrow(gone.message);
  expect(t.connections[0].server.close).toHaveBeenCalledOnce();
  await t.client.call(1, 'folders.recent', []);
  expect(t.connections).toHaveLength(2);
});

it('connects and opens again after either has failed', async () => {
  const t = setup();
  t.down(gone);
  await expect(t.client.call(1, 'folders.recent', [])).rejects.toThrow();
  const u = setup();
  await u.client.call(2, 'folders.recent', []);
  u.connections[0].call.mockRejectedValueOnce(new ServerCallError('timeout', 'slow'));
  await expect(u.client.call(1, 'folders.recent', [])).rejects.toThrow('slow');
  await u.client.call(1, 'folders.recent', []);
  expect(u.connections).toHaveLength(1);
});

it('comes back by itself when only this connection was lost', async () => {
  const t = setup();
  await t.client.post(1, { type: 'watchFiles', paths: ['/a'] });
  t.connections[0].drop();
  await settled();
  expect(t.connections[1].methods()).toEqual(['workbench.open', 'workbench.post']);
  expect(t.delivered).toEqual([[1, { type: 'fileChanged', path: '/a' }]]);
  t.client.close(1);
  t.connections[1].drop();
  await settled();
  expect(t.connections).toHaveLength(2);
});

it('goes on trying to come back when the first try fails too', async () => {
  vi.useFakeTimers();
  try {
    const t = setup();
    await t.client.post(1, { type: 'watchFiles', paths: ['/a'] });
    t.down(new ServerCallError('timeout', 'slow'));
    t.connections[0].drop();
    await vi.advanceTimersByTimeAsync(1000);
    t.up();
    expect(t.connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.connections[1].methods()).toEqual(['workbench.open', 'workbench.post']);
    t.client.close(1);
    t.down(gone);
    t.connections[1].drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('leaves out an option that was not given, which JSON would turn into null', async () => {
  const t = setup();
  await t.client.change(1, 'writeFile', ['/a', 'text', undefined]);
  expect(t.connections[0].asked().at(-1)?.[1]).toMatchObject({ args: ['/a', 'text'] });
});

it('reports a fault in work nobody waits for by its code, and an engine that is away not at all', async () => {
  const t = setup();
  await t.client.post(1, { type: 'watchFiles', paths: ['/a'] });
  t.connections[0].call.mockRejectedValueOnce(new ServerCallError('invalid', '/secret/path'));
  t.client.suspend(1, true);
  await settled();
  t.connections[0].call.mockRejectedValueOnce(gone);
  t.client.suspend(1, false);
  await settled();
  expect(t.failed.mock.calls).toEqual([['invalid']]);
});

it('has files read again that could not be read while the engine was still starting', async () => {
  const t = setup();
  t.down(gone);
  await t.client.post(1, { type: 'readFile', path: '/a' });
  await t.client.post(1, { type: 'watchFiles', paths: ['/a'] });
  t.delivered.length = 0;
  t.up();
  t.client.reconnected();
  await settled();
  expect(t.connections[0].methods()).toEqual(['workbench.open', 'workbench.post']);
  expect(t.delivered).toEqual([[1, { type: 'fileChanged', path: '/a' }]]);
});

it('asks again for folders whose answer was lost, and not for those it has', async () => {
  const t = setup();
  const entries = (path: string) => ({ type: 'dirEntries', path, entries: [] });
  for (const path of ['/a', '/b', '/c']) await t.client.post(1, { type: 'readDir', path });
  const [c] = t.connections;
  c.event('workbench.message', { client: '1', message: entries('/a') });
  const body = JSON.stringify(entries('/b'));
  c.event('workbench.part', { client: '1', id: 'b', more: false, body });
  c.drop();
  await settled();
  const folders = (at: number) =>
    t.connections[at]
      .asked()
      .flatMap(([m, p]) => (m === 'workbench.post' ? [(p as { message: object }).message] : []));
  expect(folders(1)).toEqual([{ type: 'readDir', path: '/c' }]);
  t.connections[1].event('workbench.message', { client: '1', message: entries('/c') });
  t.connections[1].drop();
  await t.client.call(1, 'folders.recent', []);
  expect(folders(2)).toEqual([]);
});

it('does not ask again for a folder the engine refused', async () => {
  const t = setup();
  await t.client.call(1, 'folders.recent', []);
  t.connections[0].call.mockRejectedValueOnce(new ServerCallError('invalid', 'bad'));
  await expect(t.client.post(1, { type: 'readDir', path: '/a' })).rejects.toThrow('bad');
  t.connections[0].drop();
  await settled();
  expect(t.connections[1].methods()).toEqual(['workbench.open']);
});

it('has a file read again before its first save after a restart, or the leave to save it is gone', async () => {
  const t = setup();
  await t.client.post(1, { type: 'watchFiles', paths: ['/out.ts', '/b.ts'] });
  t.connections[0].drop();
  const save = (path: string) => t.client.change(1, 'writeFile', [path, 'text']);
  await save('/out.ts');
  await save('/out.ts');
  await t.client.post(1, { type: 'readFile', path: '/b.ts' });
  await save('/b.ts');
  const read = (path: string) => [
    'workbench.post',
    { client: '1', message: { type: 'readFile', path } },
  ];
  const saved = (path: string) => [
    'workbench.call',
    { client: '1', call: 'writeFile', args: [path, 'text'] },
  ];
  expect(t.connections[1].asked().slice(2)).toEqual([
    read('/out.ts'),
    saved('/out.ts'),
    saved('/out.ts'),
    read('/b.ts'),
    saved('/b.ts'),
  ]);
});

it('never brings back a window that was closed', async () => {
  const t = setup();
  await t.client.post(1, { type: 'watchFiles', paths: ['/a'] });
  t.client.close(1);
  await settled();
  const before = t.connections[0].asked().length;
  await t.client.post(1, { type: 'watchFiles', paths: ['/b'] });
  await t.client.post(1, { type: 'readFile', path: '/b' });
  t.client.suspend(1, false);
  await expect(t.client.call(1, 'folders.recent', [])).rejects.toMatchObject({ kind: 'not_found' });
  expect(t.connections[0].asked()).toHaveLength(before);
  t.connections[0].drop();
  t.client.reconnected();
  await settled();
  expect(t.connections).toHaveLength(1);
});

it('opens nothing for a window that closed while the engine was starting', async () => {
  const t = setup();
  let up = () => {};
  t.wait(
    new Promise<void>((resolve) => {
      up = resolve;
    }),
  );
  const asked = t.client.call(1, 'folders.recent', []);
  t.client.close(1);
  up();
  await expect(asked).rejects.toMatchObject({ kind: 'not_found' });
  await settled();
  expect(t.connections[0].methods()).toEqual([]);
});

it('opens no window only because it was minimized, and remembers that it was', async () => {
  const t = setup();
  t.client.suspend(1, true);
  t.client.reconnected();
  await settled();
  expect(t.connections).toHaveLength(0);
  await t.client.post(1, { type: 'watchFiles', paths: ['/a'] });
  expect(t.connections[0].asked().at(-1)?.[1]).toMatchObject({ message: { paths: [] } });
});

it('answers a picture and a page that the engine refuses, so that they stop waiting', async () => {
  const t = setup();
  t.down(new ServerCallError('invalid', 'bug'));
  for (const message of [
    { type: 'md:image', requestId: 4, path: '/a.png' },
    { type: 'html:canPreview', requestId: 'p', path: '/a.html' },
  ] as const)
    await expect(t.client.post(1, message)).rejects.toThrow('bug');
  expect(t.delivered).toMatchObject([
    [1, { type: 'md:imageResult', requestId: 4, error: 'This could not be opened.' }],
    [1, { type: 'html:canPreviewResult', requestId: 'p', result: { ok: false } }],
  ]);
});

it('carries the language servers of a window, and opens its documents again after a restart', async () => {
  const s = setup();
  const msg = { type: 'lsp:open', path: '/p/a.go', languageId: 'go', version: 1, text: 'one' };
  await s.client.languages(1, { epoch: 'page', msg });
  const sent = ['workbench.call', { client: '1', call: 'lsp:open', args: [msg] }];
  expect(s.connections[0].asked()).toContainEqual(sent);
  const running = { serverKey: 'k', languageId: 'go', root: '/p', state: 'ready', pid: 7 };
  const message = { type: 'lsp:status', root: '/p', status: running };
  s.connections[0].event('workbench.message', { client: '1', message });
  s.connections[0].drop();
  expect(s.delivered.at(-1)).toMatchObject([1, { status: { state: 'stopped', pid: null } }]);
  await vi.waitFor(() => expect(s.connections[1].asked()).toContainEqual(sent));
  expect(s.connections[1].methods()[0]).toBe('workbench.open');
});

it('shows the language servers no files of a minimized window, and lets a closed one go', async () => {
  const s = setup();
  const visible = (paths: string[]) => ({ type: 'lsp:visible', paths });
  await s.client.languages(1, { epoch: 'page', msg: visible(['/p/a.go']) });
  await vi.waitFor(() => expect(s.connections[0].methods()).toContain('workbench.call'));
  s.client.suspend(1, true);
  s.client.suspend(1, false);
  const seen = s.connections[0]
    .asked()
    .flatMap(([method, params]) =>
      method === 'workbench.call'
        ? [(params as { args: { paths: string[] }[] }).args[0].paths]
        : [],
    );
  expect(seen).toEqual([['/p/a.go'], [], ['/p/a.go']]);
  s.down(new ServerCallError('disconnected', 'away'));
  s.connections[0].drop();
  const waits = s.client.languages(1, { epoch: 'page', msg: { type: 'lsp:trustState' } });
  s.client.close(1);
  expect(await waits).toEqual({ trusted: [], prompt: null });
  await expect(s.client.languages(1, { epoch: 'page', msg: visible([]) })).rejects.toThrow();
});

it('asks again after a restart for the documents a window shows, in the order it asked', async () => {
  const s = setup();
  const plans = ['a', 'b', 'a'].map((slug) => ({ type: 'plan:load', root: '/p', slug }) as const);
  const other = { type: 'plan:load', root: '/q', slug: 'a' } as const;
  for (const message of [...plans, other]) await s.client.post(1, message);
  await s.client.post(1, { type: 'plan:write', root: '/p', slug: 'c', base: '', markdown: 'x' });
  s.connections[0].drop();
  const asked = () =>
    s.connections[1]?.asked().flatMap(([, p]) => (p as { message?: unknown }).message ?? []);
  await vi.waitFor(() => expect(asked()).toEqual([plans[1], plans[2], other]));
});

it('shows a plan asked for while the engine was away, and says that one could not be saved', async () => {
  const s = setup();
  s.down(new ServerCallError('disconnected', 'away'));
  await s.client.post(1, { type: 'plan:load', root: '/p', slug: 'b' });
  expect(s.delivered).toMatchObject([[1, { type: 'plan:error', slug: 'b', op: 'load' }]]);
  s.delivered.length = 0;
  const plan = { root: '/p', slug: 'a' };
  await s.client.post(1, { type: 'plan:write', ...plan, base: '', markdown: 'x' });
  expect(s.delivered).toEqual([
    [
      1,
      { type: 'plan:error', ...plan, op: 'write', message: SERVER_DOWN_MESSAGE, uncertain: true },
    ],
  ]);
  const trust = { type: 'lsp:trustState' } as const;
  await expect(s.client.post(1, trust as never)).rejects.toThrow('away');
  s.up();
  s.client.reconnected();
  const again = [
    'workbench.post',
    { client: '1', message: { type: 'plan:load', root: '/p', slug: 'b' } },
  ];
  await vi.waitFor(() => expect(s.connections.at(-1)?.asked()).toContainEqual(again));
});

it('routes repo snapshots to the right window only while it is open', async () => {
  const t = setup();
  await t.client.post(2, { type: 'visible', ids: ['s'] });
  const sessions = { s: { repos: [] } };
  const notify = () => t.connections[0].event('workbench.repos', { client: '2', sessions });
  notify();
  expect(t.repos).toHaveBeenCalledWith(2, sessions);
  t.client.close(2);
  notify();
  expect(t.repos).toHaveBeenCalledTimes(1);
});

it('restores current project subscriptions after reconnect and resumes visible sessions on restore', async () => {
  const t = setup();
  const visible = { type: 'visible', ids: ['s'] } as const;
  const messages = [
    { type: 'changes:subscribe', sessionIds: ['s'] },
    { type: 'requestProject', path: '/a', sessionId: 's' },
    { type: 'review:loadNotes', root: '/a' },
  ] as const;
  await t.client.post(2, { type: 'visible', ids: ['old'] });
  await t.client.post(2, { type: 'requestProject', path: '/old' });
  await t.client.post(2, { type: 'visible', ids: [...visible.ids] });
  for (const m of messages)
    await t.client.post(
      2,
      m.type === 'changes:subscribe' ? { ...m, sessionIds: [...m.sessionIds] } : m,
    );
  t.client.suspend(2, true);
  await settled();
  const post = (message: unknown) => ['workbench.post', { client: '2', message }];
  const hidden = post({ type: 'visible', ids: [] });
  expect(t.connections[0].asked().at(-1)).toEqual(hidden);
  t.connections[0].drop();
  await settled();
  expect(t.connections[1].asked().slice(1)).toEqual([hidden, ...messages.map(post)]);
  t.client.suspend(2, false);
  await settled();
  expect(t.connections[1].asked().at(-1)).toEqual(post(visible));
});

it('reloads notes for each repository the page has already asked for', async () => {
  const t = setup();
  const notes = (root: string) => ({ type: 'review:loadNotes', root }) as const;
  for (const root of ['/a', '/b', '/a']) await t.client.post(1, notes(root));
  t.connections[0].drop();
  await settled();
  expect(t.connections[1].asked().slice(1)).toEqual(
    ['/b', '/a'].map((root) => ['workbench.post', { client: '1', message: notes(root) }]),
  );
});

it('minimizing during the first visible request hides the sessions before it can complete', async () => {
  const t = setup();
  await t.client.call(1, 'folders.recent', []);
  const [c] = t.connections;
  let resume!: () => void;
  c.call.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resume = resolve;
      }),
  );
  const posting = t.client.post(1, { type: 'visible', ids: ['a'] });
  await settled();
  t.client.suspend(1, true);
  await settled();
  resume();
  await posting;
  expect(c.asked().at(-1)).toEqual([
    'workbench.post',
    { client: '1', message: { type: 'visible', ids: [] } },
  ]);
});

it('sends dropped paths under the calling window without supplying its allowed roots', async () => {
  const t = setup();
  const opts = { onConflict: 'error' } as const;
  await t.client.importFiles(7, ['/source'], '/target', opts);
  expect(t.connections[0].asked()).toEqual([
    ['workbench.open', { client: '7', folders: ['/kept'] }],
    ['workbench.import', { client: '7', sources: ['/source'], targetDir: '/target', opts }],
  ]);
});

it('reports interrupted searches and retries link checks after reconnect', async () => {
  const t = setup();
  const checks = [
    { type: 'pathExists', path: '/p/a.ts' },
    { type: 'validateCommits', sessionId: 's', tokens: ['123abcd'] },
    { type: 'resolvePathToken', sessionId: 's', requestId: 13, tokens: [] },
  ] satisfies WebviewToHost[];
  t.down(new ServerCallError('disconnected', 'away'));
  for (const message of checks) await t.client.post(1, message);
  await t.client.post(1, { type: 'searchFiles', sessionId: 's', root: '/p', query: '' });
  expect(t.delivered).toEqual([
    [1, expect.objectContaining({ type: 'pathExistsResult', error: SERVER_DOWN_MESSAGE })],
    [1, expect.objectContaining({ type: 'validateCommitsResult', error: SERVER_DOWN_MESSAGE })],
    [1, expect.objectContaining({ type: 'resolvePathTokenResult', error: SERVER_DOWN_MESSAGE })],
    [1, expect.objectContaining({ type: 'searchResults', error: SERVER_DOWN_MESSAGE })],
  ]);
  t.up();
  t.client.reconnected();
  await vi.waitFor(() =>
    expect(t.connections[0]?.asked().slice(1)).toEqual(
      checks.map((message) => ['workbench.post', { client: '1', message }]),
    ),
  );
});
