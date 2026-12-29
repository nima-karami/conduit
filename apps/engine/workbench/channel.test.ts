import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { link, stat } from 'node:fs/promises';
import path from 'node:path';
import { PlanWatcher } from '@conduit/node-support/workbench/plan-watcher';
import type { Principal } from '@conduit/protocol/network/access';
import {
  type AcceptedChannel,
  type Channel,
  ChannelClosed,
} from '@conduit/protocol/network/channel';
import { workbenchDown } from '@conduit/protocol/network/channel-messages';
import { MAX_BYTES } from '@conduit/workspace/file-service';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { createTerminalAttachmentStore } from '@conduit/workspace/terminal-attachments';
import { createUnfinishedMoves } from '@conduit/workspace/workbench/unfinished-moves';
import { beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { emptySnapshot } from '../compose';
import type { Viewer } from '../mcp/viewers';
import { acceptChannel } from '../network/session/accept';
import { openWorkbenchChannel } from './channel';
import { fakeConfigDeps } from './config/config-deps.fake';
import { createConfigService } from './config/config-service';
import { createLinksReplaced } from './config/links-replaced';
import { createHost, type HostDeps } from './host';
import { made } from './outbox';
import { createPreviewTokens } from './preview/confine';
import * as sendQueue from './send-queue';

vi.mock('node:fs/promises', { spy: true });
vi.mock('./send-queue', { spy: true });

const ben: Principal = { person: 'ben', device: 'phone', via: 'client' };
let base: string;
let shared: string;
let secret: string;
beforeEach(() => {
  base = realpathSync.native(testTempDir('conduit-channel-'));
  [shared, secret] = [path.join(base, 'shared'), path.join(base, 'private')];
  for (const dir of [shared, secret]) mkdirSync(dir);
  writeFileSync(path.join(shared, 'a.ts'), 'shared text');
  writeFileSync(path.join(shared, '.env'), 'KEY=1');
  writeFileSync(path.join(secret, 'b.ts'), 'private text');
  symlinkSync(secret, path.join(shared, 'link'), 'junction');
});

/** Ben may use the session `shared`; `private` is another session on this machine. */
function setup(over: Partial<HostDeps> = {}, action: 'view' | 'write' = 'write') {
  const trash = vi.fn(async () => {});
  const host = createHost({
    access: {
      decide: (_who, asked, on) =>
        on.kind === 'session' &&
        on.session === 'shared' &&
        (action === 'write' || asked === 'files.read')
          ? { ok: true, files: 'filtered' }
          : { ok: false, error: 'no_access' },
      apply: async () => ({ ok: true, value: undefined }),
      onChanged: () => () => {},
    },
    machine: () => 'm',
    person: async () => null,
    sessions: {
      all: () => ['shared', 'private'],
      roots: (id) => [id === 'shared' ? shared : secret],
      space: () => null,
    },
    shown: { read: () => ({ sessions: [], agents: [], projects: [] }), onChanged: () => () => {} },
    userData: path.join(base, 'profile'),
    folders: () => {
      const no = async () => ({ ok: false as const, error: 'denied' as const });
      return { list: no, recent: no, details: no, search: no, create: no, async cancelSearch() {} };
    },
    trash,
    suspect: vi.fn(),
    editSession: vi.fn(),
    projectOfSpace: async () => null,
    answerAsk: vi.fn(),
    askTargets: () => [],
    moves: createUnfinishedMoves(path.join(base, 'unfinished-moves')),
    tokens: createPreviewTokens(Buffer.alloc(32, 1)),
    mcpState: null,
    permissions: { run: vi.fn(), subscribe: () => () => {} },
    config: createConfigService(fakeConfigDeps().deps),
    library: null,
    links: createLinksReplaced(path.join(base, 'links-replaced.json')),
    log: { info: vi.fn() },
    ...over,
  });
  const sent: unknown[] = [];
  const answers = new Map<string, (answer: unknown) => void>();
  const send = vi.fn(async (text: string) => {
    const down = workbenchDown.parse(JSON.parse(text));
    sent.push(down);
    if ('id' in down) answers.get(down.id)?.(down);
  });
  const log = { info: vi.fn() };
  const channel = openWorkbenchChannel(host, { send, close: vi.fn() }, ben, log);
  const hold = vi.fn((_work: Promise<unknown>) => {});
  const post = (message: unknown) =>
    channel.handle({ kind: 'workbench', body: { post: message } }, ben, 'filtered', hold);
  const call = async (name: string, ...args: unknown[]) => {
    const id = randomUUID();
    const answer = new Promise<unknown>((resolve) => answers.set(id, resolve));
    await channel.handle(
      { kind: 'workbench', body: { id, call: name, args } },
      ben,
      'filtered',
      hold,
    );
    return answer;
  };
  const messages = () =>
    sent.flatMap((m) => (m && typeof m === 'object' && 'message' in m ? [m.message] : []));
  return { host, channel, hold, post, call, messages, sent, send, trash, log };
}
const at = (...parts: string[]) => path.join(shared, ...parts);
const version = (text: string) => createHash('sha256').update(text).digest('hex');

it('answers the first visible request with sessions before the MCP and timer snapshots', async () => {
  const snapshot = emptySnapshot();
  const { channel, host, post, messages } = setup({
    shown: {
      read: () => ({
        ...snapshot.stores,
        sessions: [
          {
            id: 'shared',
            name: 'Shared agent',
            agentId: 'claude',
            home: shared,
            roots: [],
            status: 'running',
            createdAt: 1,
            lastActiveAt: 2,
            attentionReason: null,
            completions: 0,
            runtime: { generation: 1, spawn: 'live', reportedStatus: null, lastSize: null },
          },
        ],
      }),
      onChanged: () => () => {},
    },
    mcpState: { read: () => snapshot.mcp, answer: vi.fn() },
    timers: {
      editTimer: vi.fn(),
      timerSession: () => undefined,
      setterName: () => undefined,
      timerState: () => ({ type: 'timer:state', ...snapshot.timers }),
    },
  });
  try {
    await post({ type: 'visible', ids: ['shared'] });
    await vi.waitFor(() => {
      const startup = messages().filter((message) =>
        ['state', 'mcp:state', 'timer:state'].includes((message as HostToWebview).type),
      );
      expect(startup).toMatchObject([
        { type: 'state', sessions: [{ id: 'shared' }] },
        { type: 'mcp:state' },
        { type: 'timer:state' },
      ]);
    });
  } finally {
    channel.dispose(null);
    host.close();
  }
});

it('says which read of a file and of a folder it answers', async () => {
  const { post, messages } = setup();
  await post({ type: 'readFile', path: at('a.ts'), asked: 3 });
  await post({ type: 'readDir', path: at(''), asked: 4 });
  await vi.waitFor(() =>
    expect(messages()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'fileContent', asked: 3 }),
        expect.objectContaining({ type: 'dirEntries', asked: 4 }),
      ]),
    ),
  );
});

it('reads a file for another person and answers a call under its own id', async () => {
  const { post, call, messages } = setup();
  await post({ type: 'readFile', path: at('a.ts') });
  await vi.waitFor(() =>
    expect(messages()).toMatchObject([
      {
        type: 'fileContent',
        doc: { path: at('a.ts'), content: 'shared text', hash: version('shared text') },
      },
    ]),
  );
  expect(
    await call('writeFile', at('a.ts'), 'new', { expected: version('shared text') }),
  ).toMatchObject({
    ok: true,
    value: { ok: true },
  });
  expect(readFileSync(at('a.ts'), 'utf8')).toBe('new');
});

it('requires a file version and allows only one save of the version read by two clients', async () => {
  const { call } = setup();
  const other = setup().call;
  const file = at('a.ts');
  expect(await call('writeFile', file, 'omitted')).toMatchObject({ ok: false, error: 'invalid' });
  expect(await call('writeFile', file, 'new', { expected: null })).toMatchObject({
    ok: true,
    value: { ok: false, conflict: 'changed', currentHash: version('shared text') },
  });
  expect(readFileSync(file, 'utf8')).toBe('shared text');
  const expected = version('shared text');
  const results = await Promise.all([
    call('writeFile', file, 'first', { expected }),
    other('writeFile', file, 'second', { expected }),
  ]);
  const winner = readFileSync(file, 'utf8');
  expect(['first', 'second']).toContain(winner);
  expect(results).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        value: expect.objectContaining({ ok: true, hash: version(winner) }),
      }),
      expect.objectContaining({
        value: expect.objectContaining({
          ok: false,
          conflict: 'changed',
          currentHash: version(winner),
        }),
      }),
    ]),
  );
  const fresh = at('fresh.ts');
  expect(await call('writeFile', fresh, 'stale', { expected })).toMatchObject({
    value: { ok: false, conflict: 'deleted', currentHash: null },
  });
  expect(existsSync(fresh)).toBe(false);
  expect(await call('writeFile', fresh, 'created', { expected: null })).toMatchObject({
    value: { ok: true, hash: version('created') },
  });
  expect(readFileSync(fresh, 'utf8')).toBe('created');
});

it.each([
  ['binary', '\0binary'],
  ['truncated', 'x'.repeat(MAX_BYTES + 1)],
])('gives a %s file no writable version and preserves its bytes', async (kind, content) => {
  const { call, host } = setup();
  const messages: unknown[] = [];
  const client = host.open(ben, async (message) => void messages.push(made(message)));
  const file = at(`${kind}.txt`);
  writeFileSync(file, content);
  await client.post({ type: 'readFile', path: file }, 'filtered');
  await client.sent();
  expect(messages[0]).toMatchObject({ type: 'fileContent', doc: { path: file, [kind]: true } });
  expect(messages[0]).not.toHaveProperty('doc.hash');
  expect(await call('writeFile', file, 'overwrite', { expected: version(content) })).toMatchObject({
    value: { ok: false, conflict: 'changed', error: 'This file cannot be saved as text.' },
  });
  expect(readFileSync(file, 'utf8')).toBe(content);
});

it('refuses to create binary or oversized content through the text writer', async () => {
  const { call } = setup();
  const file = at('new.txt');
  for (const content of ['\0binary', 'x'.repeat(MAX_BYTES + 1)]) {
    expect(await call('writeFile', file, content, { expected: null })).toMatchObject({
      value: { ok: false },
    });
    expect(existsSync(file)).toBe(false);
  }
});

it('answers a retry with the existing version without rewriting the file', async () => {
  const { call } = setup();
  const file = at('a.ts');
  const old = version('shared text');
  const saved = version('saved');
  expect(await call('writeFile', file, 'saved', { expected: old })).toMatchObject({
    value: { ok: true, hash: saved },
  });
  const first = statSync(file, { bigint: true });
  for (const expected of [old, null]) {
    expect(await call('writeFile', file, 'saved', { expected })).toMatchObject({
      value: { ok: true, hash: saved },
    });
    const after = statSync(file, { bigint: true });
    expect([after.ino, after.mtimeNs, after.ctimeNs]).toEqual([
      first.ino,
      first.mtimeNs,
      first.ctimeNs,
    ]);
  }
});

it('restores a missing folder under a shared root only for an explicit create', async () => {
  const { call } = setup();
  const folder = at('missing', 'nested');
  const file = path.join(folder, 'edit.txt');
  expect(await call('writeFile', file, 'mine', { expected: version('before') })).toMatchObject({
    value: { ok: false, conflict: 'deleted', currentHash: null },
  });
  expect(existsSync(folder)).toBe(false);
  expect(await call('writeFile', file, 'mine', { expected: null })).toMatchObject({
    value: { ok: true, hash: version('mine') },
  });
  expect(readFileSync(file, 'utf8')).toBe('mine');
  const privateFolder = path.join(secret, 'missing');
  expect(
    await call('writeFile', path.join(privateFolder, 'edit.txt'), 'mine', { expected: null }),
  ).toMatchObject({
    value: { ok: false },
  });
  expect(existsSync(privateFolder)).toBe(false);
});

it('creates an exclusive file when the drive cannot make a hard link', async () => {
  const { call } = setup();
  const file = at('fallback.txt');
  const linkSpy = vi.mocked(link);
  linkSpy.mockClear();
  linkSpy.mockRejectedValueOnce(Object.assign(new Error('no hard links'), { code: 'ENOTSUP' }));
  expect(await call('writeFile', file, 'created', { expected: null })).toMatchObject({
    value: { ok: true, hash: version('created') },
  });
  expect(linkSpy).toHaveBeenCalledWith(expect.any(String), file);
  expect(readFileSync(file, 'utf8')).toBe('created');
  expect(readdirSync(shared).sort()).toEqual(['.env', 'a.ts', 'fallback.txt', 'link']);
});

it("shows neither a project's secrets nor another session's files through a link", async () => {
  const { post, messages } = setup();
  const files = [at('.env'), at('link', 'b.ts'), path.join(secret, 'b.ts')];
  for (const file of files) await post({ type: 'readFile', path: file });
  await post({ type: 'readDir', path: at('link') });
  await post({ type: 'readDir', path: shared });
  await vi.waitFor(() => expect(messages()).toHaveLength(5));
  expect(JSON.stringify(messages())).not.toMatch(/KEY=1|private text/);
  for (const file of files)
    expect(messages()).toContainEqual({
      type: 'fileContent',
      doc: expect.objectContaining({ path: file, content: '', error: expect.any(String) }),
    });
  expect(messages()).toContainEqual({
    type: 'dirEntries',
    path: at('link'),
    entries: [],
    unread: true,
  });
  const listed = messages().find((m) => (m as { path?: string }).path === shared);
  const names = (listed as { entries: { name: string }[] }).entries.map((e) => e.name);
  expect(names).toContain('a.ts');
  expect(names).not.toContain('.env');
});

it('changes nothing it may not open, with every kind of change', async () => {
  const { call, trash } = setup();
  const [inside, outside] = [at('a.ts'), at('link', 'b.ts')];
  const tries: [string, ...unknown[]][] = [
    ['writeFile', outside, 'x', { expected: version('private text') }],
    ['writeFile', at('.env'), 'x', { expected: version('KEY=1') }],
    ['fsMutate', { op: 'createFile', path: at('link', 'new') }],
    ['fsMutate', { op: 'remove', path: outside }],
    ['fsMutate', { op: 'rename', from: at('.env'), to: at('env.txt') }],
    ['fsMutate', { op: 'rename', from: inside, to: at('.env.local') }],
    ['fsMove', outside, at('b.ts')],
    ['fsCopy', at('.env'), at('env.txt')],
    ['fsCopy', inside, at('link', 'c.ts')],
    [
      'upload',
      { id: 'u', folder: at('link'), name: 'n', base64: '', last: true, onConflict: 'refuse' },
    ],
  ];
  for (const [name, ...args] of tries)
    expect(await call(name, ...args), `${name} ${JSON.stringify(args)}`).toMatchObject({
      ok: true,
      value: { ok: false },
    });
  expect(trash).not.toHaveBeenCalled();
  expect(readFileSync(path.join(secret, 'b.ts'), 'utf8')).toBe('private text');
});

it('moves no folder that holds a secret, and replaces none', async () => {
  const { call, trash } = setup();
  for (const dir of ['.docker', '.config/gh', 'plain/sub', 'clean/sub'])
    mkdirSync(at(dir), { recursive: true });
  writeFileSync(at('.docker', 'config.json'), 'auth');
  writeFileSync(at('.config', 'gh', 'hosts.yml'), 'token');
  writeFileSync(at('plain', 'sub', '.env'), 'KEY=2');
  writeFileSync(at('clean', 'sub', 'a.ts'), 'fine');
  symlinkSync(secret, at('clean', 'away'), 'junction');
  const replace = { onConflict: 'replace' };
  const refused: [string, ...unknown[]][] = [
    ['fsMutate', { op: 'rename', from: at('.docker'), to: at('zdocker') }],
    ['fsMutate', { op: 'rename', from: at('.config'), to: at('zconfig') }],
    ['fsMove', at('.docker'), at('zdocker')],
    ['fsCopy', at('.docker'), at('zdocker')],
    ['fsCopy', at('plain'), at('zplain')],
    // A link out of the project counts as what it leads to.
    ['fsCopy', at('clean'), at('zclean')],
    ['fsCopy', at('a.ts'), at('plain'), replace],
    ['fsMove', at('a.ts'), at('plain'), replace],
  ];
  for (const [name, ...args] of refused)
    expect(await call(name, ...args), JSON.stringify(args)).toMatchObject({
      value: { ok: false },
    });
  expect(readdirSync(shared).filter((name) => name.startsWith('z'))).toEqual([]);
  expect(readFileSync(at('plain', 'sub', '.env'), 'utf8')).toBe('KEY=2');
  expect(trash).not.toHaveBeenCalled();
  const fine = { op: 'rename', from: at('clean', 'sub'), to: at('clean', 'zsub') };
  expect(await call('fsMutate', fine)).toMatchObject({ value: { ok: true } });
});

it('answers a read that carries a number under that number', async () => {
  const { post, messages } = setup();
  await post({ type: 'readFile', path: at('a.ts'), auto: true, requestId: 7 });
  await vi.waitFor(() =>
    expect(messages()).toMatchObject([
      { type: 'fileContent', requestId: 7, doc: { path: at('a.ts'), content: 'shared text' } },
    ]),
  );
});

it('lets someone who may only look read a file and not save it', async () => {
  const { post, call, messages } = setup({}, 'view');
  await post({ type: 'readFile', path: at('a.ts') });
  await vi.waitFor(() => expect(messages()).toMatchObject([{ doc: { content: 'shared text' } }]));
  const saved = await call('writeFile', at('a.ts'), 'mine', { expected: version('shared text') });
  // Reading a file gives this computer's editor leave to save it. It gives nobody else that.
  expect(saved).toMatchObject({ value: { ok: false } });
  expect(readFileSync(at('a.ts'), 'utf8')).toBe('shared text');
});

it('never stages a browser drop for a person who may only view the folder', async () => {
  const { call, host } = setup({}, 'view');
  try {
    const before = readdirSync(shared).sort();
    const result = await call('upload', {
      id: 'browser-drop',
      folder: shared,
      name: 'new.txt',
      onConflict: 'refuse',
      entry: 'begin',
      bytes: 1,
      directory: false,
    });
    expect(result).toMatchObject({ value: { ok: false } });
    expect(readdirSync(shared).sort()).toEqual(before);
  } finally {
    host.close();
  }
});

it('answers a request it cannot take, and the channel stays open for the next one', async () => {
  const { post, call, messages } = setup();
  expect(await call('noSuchCall')).toMatchObject({ ok: false, error: 'invalid' });
  expect(await call('writeFile', 5)).toMatchObject({ ok: false, error: 'invalid' });
  await post({ type: 'term:close', sessionId: 'shared' });
  await vi.waitFor(() => expect(messages()).toMatchObject([{ type: 'error' }]));
  expect(await call('fsMutate', { op: 'createFile', path: at('c.ts') })).toMatchObject({
    ok: true,
  });
});

it('takes the next message while a request is still running', async () => {
  // The channel hands over one message after the other, so a cancel would wait for what it cancels.
  const { channel, call, sent, hold } = setup({ trash: () => new Promise(() => {}) });
  const args = [{ op: 'remove', path: at('a.ts') }];
  const body = { id: randomUUID(), call: 'fsMutate', args };
  await channel.handle({ kind: 'workbench', body }, ben, 'filtered', hold);
  expect(await call('folders.cancelSearch', { id: randomUUID() })).toMatchObject({ ok: true });
  expect(sent).toHaveLength(1);
});

it('holds a request until its work has ended, so that access is watched meanwhile', async () => {
  let release = () => {};
  const removing = new Promise<void>((r) => {
    release = r;
  });
  const { channel, hold } = setup({ trash: () => removing });
  const args = [{ op: 'remove', path: at('a.ts') }];
  const body = { id: randomUUID(), call: 'fsMutate', args };
  await channel.handle({ kind: 'workbench', body }, ben, 'filtered', hold);
  expect(hold).toHaveBeenCalledOnce();
  const settled = vi.fn();
  void hold.mock.calls[0][0].then(settled);
  await new Promise(setImmediate);
  expect(settled).not.toHaveBeenCalled();
  release();
  await vi.waitFor(() => expect(settled).toHaveBeenCalled());
});

it('refuses more file content than one client may have waiting', async () => {
  const { channel, sent, hold } = setup();
  const content = 'x'.repeat(15 * 1024 * 1024);
  for (let i = 0; i < 6; i++) {
    const body = {
      id: randomUUID(),
      call: 'writeFile',
      args: [at(`${i}.txt`), content, { expected: null }],
    };
    void channel.handle({ kind: 'workbench', body }, ben, 'filtered', hold);
  }
  await vi.waitFor(() => expect(sent).toHaveLength(6), { timeout: 5000 });
  const refused = sent.filter((m) => (m as { error?: string }).error === 'limit');
  expect(refused).toHaveLength(2);
});

it('refuses work beyond what one client may have going at once', async () => {
  let release = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const { call } = setup({ trash: () => held });
  writeFileSync(at('x'), '');
  const waiting = Array.from({ length: 64 }, () =>
    call('fsMutate', { op: 'remove', path: at('x') }),
  );
  expect(await call('fsMutate', { op: 'createFile', path: at('y') })).toMatchObject({
    ok: false,
    error: 'limit',
  });
  // A cancel is what makes room again.
  expect(await call('folders.cancelSearch', { id: randomUUID() })).toMatchObject({ ok: true });
  release();
  await Promise.all(waiting);
  expect(await call('fsMutate', { op: 'createFile', path: at('y') })).toMatchObject({ ok: true });
});

it('says a file is too large when the channel cannot carry it, and goes on', async () => {
  const { post, messages, send } = setup();
  send.mockRejectedValueOnce(new ChannelClosed('limit'));
  await post({ type: 'readFile', path: at('a.ts') });
  // Two reads at once can end in either order, and then only the newest is answered.
  await vi.waitFor(() => expect(messages()).toHaveLength(1));
  await post({ type: 'readFile', path: at('a.ts') });
  await vi.waitFor(() =>
    expect(messages()).toMatchObject([
      { doc: { path: at('a.ts'), content: '', error: expect.stringMatching(/too large/) } },
      { doc: { content: 'shared text' } },
    ]),
  );
});

it('answers only the newest of two reads of one file when the older one ends last', async () => {
  const { post, messages, hold } = setup();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { stat: real } =
    await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const before = vi.mocked(stat).mock.calls.length;
  vi.mocked(stat).mockImplementationOnce(async (...args) => {
    await held;
    return real(...args);
  });
  await post({ type: 'readFile', path: at('a.ts'), asked: 1 });
  await vi.waitFor(() => expect(vi.mocked(stat).mock.calls.length).toBeGreaterThan(before));
  await post({ type: 'readFile', path: at('a.ts'), asked: 2 });
  await vi.waitFor(() => expect(messages()).toHaveLength(1));
  release();
  await Promise.all(hold.mock.calls.map(([work]) => work));
  expect(messages()).toMatchObject([{ asked: 2, doc: { content: 'shared text' } }]);
});

it('sends nothing after it has ended', async () => {
  const { channel, post, sent } = setup();
  const reading = post({ type: 'readFile', path: at('a.ts') });
  channel.dispose(null);
  await reading;
  await expect(post({ type: 'readFile', path: at('a.ts') })).resolves.toBeUndefined();
  expect(sent).toEqual([]);
});

it('says nothing about a call that finishes after the channel has ended', async () => {
  let release = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const trash = vi.fn(() => held);
  const { channel, sent, hold } = setup({ trash });
  const args = [{ op: 'remove', path: at('a.ts') }];
  const body = { id: randomUUID(), call: 'fsMutate', args };
  await channel.handle({ kind: 'workbench', body }, ben, 'filtered', hold);
  await vi.waitFor(() => expect(trash).toHaveBeenCalled());
  channel.dispose(null);
  release();
  await new Promise((r) => setTimeout(r, 50));
  expect(sent).toEqual([]);
});

it('leaves nothing of an upload that the client never finished', async () => {
  const { channel, call } = setup();
  const part = { id: 'u', folder: shared, name: 'n', base64: 'eA==', last: false };
  await call('upload', { ...part, onConflict: 'refuse' });
  const halves = () => readdirSync(shared).filter((name) => name.startsWith('.conduit-upload'));
  expect(halves()).toHaveLength(1);
  channel.dispose(null);
  await vi.waitFor(() => expect(halves()).toEqual([]));
});

it('takes a request with no word about access for one from another person', async () => {
  const { host } = setup();
  const said: (HostToWebview | null)[] = [];
  const client = host.open(ben, async (message) => void said.push(made(message)));
  await client.post({ type: 'readFile', path: at('.env') });
  await vi.waitFor(() =>
    expect(said).toMatchObject([{ doc: { content: '', error: expect.any(String) } }]),
  );
});

it("gives no address and no page of a secret or of another session's files", async () => {
  const { host, post, call, messages } = setup();
  writeFileSync(at('page.html'), '<p>');
  for (const file of [at('page.html'), at('.env'), at('link', 'b.ts'), path.join(secret, 'b.ts')])
    await post({ type: 'html:canPreview', requestId: file, path: file });
  await vi.waitFor(() => expect(messages()).toHaveLength(4));
  const resultFor = (requestId: string) => {
    const found = messages().find((m) => (m as { requestId: string }).requestId === requestId);
    return (found as { result: { ok: boolean } }).result;
  };
  const may = [at('page.html'), at('.env'), at('link', 'b.ts'), path.join(secret, 'b.ts')].map(
    (file) => resultFor(file).ok,
  );
  expect(may).toEqual([true, false, false, false]);
  // The same answer for one that isn't there, or the answer says which secrets exist.
  await post({ type: 'html:canPreview', requestId: 'gone', path: at('.env.gone') });
  await vi.waitFor(() => expect(messages()).toHaveLength(5));
  expect(resultFor('gone')).toEqual(resultFor(at('.env')));
  expect(await call('previewOrigin', secret)).toMatchObject({ ok: false, error: 'not_found' });

  const tokens = createPreviewTokens(Buffer.alloc(32, 1));
  const load = async (root: string, url: string) => {
    const send = vi.fn(async (_text: string) => {});
    const page = host.openPreview({ name: (await tokens.grant(root))?.token ?? '', send }, ben);
    await page.handle(
      { kind: 'preview', body: { id: randomUUID(), path: url } },
      ben,
      'filtered',
      vi.fn(),
    );
    return JSON.parse(send.mock.calls[0][0]);
  };
  expect(await load(shared, '/page.html')).toMatchObject({ status: 200 });
  expect(await load(secret, '/b.ts')).toMatchObject({ error: 'not_found' });
});

it('stops telling about a file once its project is no longer shared', async () => {
  let shared = true;
  const access: HostDeps['access'] = {
    decide: (_who, _action, on) =>
      shared && on.kind === 'session' && on.session === 'shared'
        ? { ok: true, files: 'filtered' }
        : { ok: false, error: 'no_access' },
    apply: async () => ({ ok: true, value: undefined }),
    onChanged: () => () => {},
  };
  const { hold, post, messages } = setup({ access });
  await post({ type: 'watchFiles', paths: [at('a.ts')] });
  await hold.mock.calls[0][0];
  const change = { type: 'fileChanged', path: at('a.ts') };
  // macOS can lose a change in the first milliseconds of a watch, so one write may not show that it is up.
  await vi.waitFor(
    () => {
      writeFileSync(at('a.ts'), 'one more');
      expect(messages()).toContainEqual(change);
    },
    { timeout: 5000, interval: 400 },
  );
  await new Promise((r) => setTimeout(r, 500));
  const before = messages().length;
  shared = false;
  writeFileSync(at('a.ts'), 'and another');
  await new Promise((r) => setTimeout(r, 1500));
  expect(messages()).toHaveLength(before);
});

it('says that an answer was too large when it is not a file, and goes on', async () => {
  const { post, messages, send } = setup();
  send.mockRejectedValueOnce(new ChannelClosed('limit'));
  await post({ type: 'readDir', path: shared });
  await vi.waitFor(() => expect(messages()).toHaveLength(1));
  await post({ type: 'readFile', path: at('a.ts') });
  await vi.waitFor(() =>
    expect(messages()).toMatchObject([
      { type: 'error', message: expect.stringMatching(/too large/) },
      { doc: { path: at('a.ts'), content: 'shared text' } },
    ]),
  );
});

it("changes nothing in a project the owner's client may only look at, also through a link", async () => {
  const { host } = setup({
    access: {
      decide: (_who, asked, on) =>
        on.kind === 'session' && (on.session === 'shared' || asked === 'files.read')
          ? { ok: true, files: 'owner' }
          : { ok: false, error: 'no_access' },
      apply: async () => ({ ok: true, value: undefined }),
      onChanged: () => () => {},
    },
  });
  const client = host.open(ben, vi.fn());
  const save = (file: string, before: string) =>
    client.call('writeFile', [file, 'new', { expected: version(before) }], 'owner');
  expect(await save(at('link', 'b.ts'), 'private text')).toMatchObject({ ok: false });
  expect(readFileSync(path.join(secret, 'b.ts'), 'utf8')).toBe('private text');
  expect(await save(at('a.ts'), 'shared text')).toMatchObject({ ok: true });
});

it('reads, lists, watches and previews without holding up the engine on a slow disk', async () => {
  const looked = vi.spyOn(PlanWatcher.prototype, 'reconcile');
  const { host, post, messages } = setup();
  const local: (HostToWebview | null)[] = [];
  const window = host.open('local', async (m) => void local.push(made(m)));
  // A client that opens has its folders looked up once, soon after. This is about its requests.
  await vi.waitFor(() => expect(looked).toHaveBeenCalled());
  looked.mockRestore();
  // The same function everywhere in the process, so whoever calls it is seen.
  const blocking = vi.spyOn(realpathSync, 'native');
  try {
    writeFileSync(at('page.html'), '<p>');
    const asks = [
      { type: 'watchFiles', paths: [at('a.ts')] },
      { type: 'readFile', path: at('a.ts') },
      { type: 'readDir', path: shared },
      { type: 'md:image', requestId: 1, path: at('a.png') },
      { type: 'html:canPreview', requestId: 'p', path: at('page.html') },
    ];
    for (const ask of asks) {
      await post(ask);
      await window.post(ask);
    }
    await vi.waitFor(() => expect(messages()).toHaveLength(4));
    expect(local).toHaveLength(4);
    expect(blocking).not.toHaveBeenCalled();
  } finally {
    blocking.mockRestore();
    window.close();
  }
});

/** Nothing is confirmed, so what may be under way at once is, and the rest waits. */
it.each([
  ['one large answer', 1, 256 * 1024],
  ['eight small ones', 8, 10],
])('gives no answer to who loses access while %s on the way', async (_what, room, size) => {
  for (let i = 0; i <= room; i++) writeFileSync(at(`${i}.md`), `${i}:`.padEnd(size, 'x'));
  const { host } = setup();
  let mayUse = true;
  let changed = () => {};
  let deliver: Parameters<Channel['onMessage']>[0] = () => {};
  const texts: string[] = [];
  const allowed: boolean[] = [];
  let first = () => {};
  const slow = new Promise<void>((resolve) => {
    first = resolve;
  });
  const channel: AcceptedChannel = {
    kind: 'rpc',
    name: 'workbench',
    connectionId: '',
    onMessage: (listener) => {
      deliver = listener;
    },
    onClose() {},
    mayStillSend() {},
    send: async (text) => {
      if (close.mock.calls.length) throw new ChannelClosed('no_access');
      texts.push(text);
      allowed.push(mayUse);
      await slow;
    },
    close: vi.fn(),
  };
  const close = vi.mocked(channel.close);
  const key = { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) } as const;
  const dates = { iat: 0, exp: Date.now() + 86_400_000, serial: randomUUID() };
  const [sub, person] = [randomUUID(), randomUUID()];
  acceptChannel(
    {
      machine: 'm',
      dropped: () => {},
      access: {
        blocked: () => null,
        reaches: () => mayUse,
        decide: () =>
          mayUse ? { ok: true, files: 'filtered' } : { ok: false, error: 'no_access' },
        apply: async () => ({ ok: true, value: undefined }),
        onChanged: (listener) => {
          changed = listener;
          return () => {};
        },
      },
      resolve: () => [{ kind: 'session', machine: 'm', session: 'shared' }],
      open: (opened, who) => openWorkbenchChannel(host, opened, who, { info: vi.fn() }),
    },
    { iss: 'https://cloud.test', sub, person, kind: 'client', sign: key, encrypt: key, ...dates },
    channel,
  );
  for (let i = 0; i <= room; i++)
    await deliver(JSON.stringify({ post: { type: 'readFile', path: at(`${i}.md`) } }));
  // The last answer waits behind the others: all reads ended long ago.
  await vi.waitFor(() => expect(texts).toHaveLength(room));
  // Of every kind, so that each class has something waiting.
  for (const post of [
    { type: 'readFile', path: at('a.ts'), auto: true },
    { type: 'readDir', path: shared },
    { type: 'readFile', path: at('0.md'), auto: true, requestId: 1 },
  ])
    await deliver(JSON.stringify({ post }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(close).not.toHaveBeenCalled();
  mayUse = false;
  changed();
  expect(close).toHaveBeenCalledWith('no_access');
  first();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(texts).toHaveLength(room);
  expect(allowed).not.toContain(false);
});

/** Another device that confirms a message only when told to. */
function slowClient(over: Partial<HostDeps> = {}) {
  const s = setup(over);
  const waiting: (() => void)[] = [];
  const take = s.send.getMockImplementation();
  s.send.mockImplementation(async (text) => {
    await take?.(text);
    await new Promise<void>((resolve) => waiting.push(resolve));
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
  return { ...s, waiting, settle };
}

it('sends a file without a round trip for each message before it', async () => {
  const { post, messages, waiting } = slowClient();
  for (let i = 0; i < 6; i++) {
    writeFileSync(at(`${i}.md`), `text ${i}`);
    await post({ type: 'readFile', path: at(`${i}.md`) });
  }
  // None of them was confirmed.
  await vi.waitFor(() => expect(messages()).toHaveLength(6));
  expect(waiting).toHaveLength(6);
});

it('has one large picture under way at a time, and at most eight messages', async () => {
  const { post, messages, waiting, settle } = slowClient();
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(1024 * 1024)]);
  for (const name of ['1.png', '2.png', '3.png']) {
    writeFileSync(at(name), png);
    await post({ type: 'readFile', path: at(name) });
  }
  for (let under = 1; under <= 3; under++) {
    await vi.waitFor(() => expect(messages()).toHaveLength(under));
    await settle();
    expect(messages()).toHaveLength(under);
    expect(waiting).toHaveLength(1);
    waiting.shift()?.();
  }
  for (let i = 0; i < 12; i++) {
    writeFileSync(at(`${i}.md`), 'small');
    await post({ type: 'readFile', path: at(`${i}.md`) });
  }
  await vi.waitFor(() => expect(waiting).toHaveLength(8));
  await settle();
  expect(waiting).toHaveLength(8);
  waiting.shift()?.();
  await vi.waitFor(() => expect(messages()).toHaveLength(3 + 9));
});

it('sends a clicked file before what the app read again by itself, and none whose tab is closed', async () => {
  const { post, messages, waiting } = slowClient();
  const paths = Array.from({ length: 12 }, (_, i) => at(`${i}.md`));
  for (const path of paths) writeFileSync(path, 'text');
  await post({ type: 'watchFiles', paths });
  const read = vi.mocked(stat).mock.calls.length;
  for (const path of paths.slice(0, 10)) await post({ type: 'readFile', path, auto: true });
  await vi.waitFor(() => expect(waiting).toHaveLength(7));
  await vi.waitFor(() => expect(vi.mocked(stat).mock.calls.length).toBeGreaterThan(read + 9));
  await post({ type: 'readFile', path: paths[10] });
  await vi.waitFor(() => expect(messages()).toHaveLength(8));
  const sent = () => messages().map((m) => (m as { doc: { path: string } }).doc.path);
  expect(sent()[7]).toBe(paths[10]);
  // Waits, as the place for a clicked file is taken.
  await post({ type: 'readFile', path: paths[11] });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await post({ type: 'watchFiles', paths: paths.slice(0, 11) });
  await vi.waitFor(() => {
    waiting.shift()?.();
    expect(new Set(sent())).toEqual(new Set(paths.slice(0, 11)));
  });
});

it('never swaps the answers about one file, whatever their size', async () => {
  const { createSendQueue } = await vi.importActual<typeof import('./send-queue')>('./send-queue');
  const queued = vi.fn();
  vi.mocked(sendQueue.createSendQueue).mockImplementationOnce((whole) => {
    const queue = createSendQueue(whole);
    return {
      ...queue,
      send(...args) {
        queued();
        return queue.send(...args);
      },
    };
  });
  const { post, messages, waiting } = slowClient();
  const sizes = [10, 90_000, 20, 30, 70_000, 40, 50, 60, 70, 80, 90, 100];
  const texts = sizes.map((size, i) => `${i}:`.padEnd(size, 'x'));
  for (const [i, text] of texts.entries()) {
    writeFileSync(at('a.ts'), text);
    await post({ type: 'readFile', path: at('a.ts') });
    // The read has ended before the file changes again, and its answer waits its turn.
    await vi.waitFor(() => expect(queued).toHaveBeenCalledTimes(i + 1));
  }
  const contents = () => messages().map((m) => (m as { doc: { content: string } }).doc.content);
  await vi.waitFor(() => {
    waiting.shift()?.();
    expect(contents()).toHaveLength(texts.length);
  });
  expect(contents()).toEqual(texts);
});

it('sends nothing of a lost connection on the next one', async () => {
  const lost = slowClient();
  for (let i = 0; i < 12; i++) {
    writeFileSync(at(`${i}.md`), `old ${i}`);
    await lost.post({ type: 'readFile', path: at(`${i}.md`) });
  }
  await vi.waitFor(() => expect(lost.waiting).toHaveLength(8));
  lost.channel.dispose('machine_offline');
  writeFileSync(at('a.ts'), 'new');
  const next = setup();
  await next.post({ type: 'readFile', path: at('a.ts') });
  for (const confirm of lost.waiting) confirm();
  await lost.settle();
  expect(lost.messages()).toHaveLength(8);
  expect(next.messages()).toMatchObject([{ doc: { content: 'new' } }]);
});

it('says that a refused watch replaced nothing', async () => {
  const { post, hold } = setup();
  await post({ type: 'watchFiles', paths: [at('a.ts')] });
  await post({ type: 'watchFiles', paths: [], extra: 1 });
  const [taken, refused] = await Promise.all(hold.mock.calls.map(([work]) => work));
  expect(taken).not.toBe(false);
  expect(refused).toBe(false);
});

it('says that the answer to a call was too large, and goes on', async () => {
  const { call, send } = setup();
  send.mockRejectedValueOnce(new ChannelClosed('limit'));
  const make = (name: string) => call('fsMutate', { op: 'createFile', path: at(name) });
  expect(await make('one')).toMatchObject({ ok: false, error: 'limit' });
  expect(await make('two')).toMatchObject({ ok: true });
});

it('refuses local import and test controls like any other unknown network call', async () => {
  const { host, call } = setup();
  try {
    for (const name of [
      'workbench.import',
      'workbench.describePaths',
      'fsImport',
      'workbench.inspect',
    ])
      expect(
        await call(name, { client: 'a', sources: [path.join(secret, 'b.ts')], targetDir: shared }),
      ).toMatchObject({ ok: false, error: 'invalid' });
    expect(readdirSync(shared)).not.toContain('b.ts');
  } finally {
    host.close();
  }
});

it('a viewer cannot stage a terminal attachment or use a legacy discard call', async () => {
  const root = path.join(base, 'paste');
  const store = createTerminalAttachmentStore(root, vi.fn());
  const stage = vi.spyOn(store, 'stageFiles');
  let controls = false;
  const { host, call } = setup({ attachments: store, mayPaste: () => controls });
  try {
    const files = [{ name: 'note.txt', base64: Buffer.from('paste').toString('base64') }];
    expect(await call('pasteFiles', 'shared', files)).toMatchObject({ ok: false });
    expect(stage).not.toHaveBeenCalled();

    controls = true;
    const staged = await call('pasteFiles', 'shared', files);
    expect(staged).toMatchObject({ ok: true, value: [expect.any(String)] });
    if (
      !staged ||
      typeof staged !== 'object' ||
      !('value' in staged) ||
      !Array.isArray(staged.value)
    )
      throw Error('missing staged attachment');
    const [file] = staged.value;
    expect(readFileSync(file, 'utf8')).toBe('paste');
    controls = false;
    expect(
      await call('remote.discardImages', 'shared', path.basename(path.dirname(file))),
    ).toMatchObject({
      ok: false,
    });
    expect(existsSync(file)).toBe(true);
    await store.releaseMissing(() => false);
    expect(existsSync(file)).toBe(false);
  } finally {
    host.close();
    await store.releaseMissing(() => false);
  }
});

/** This client's channel as a window an agent's work can be shown in. */
function shown(over: Partial<HostDeps> = {}, asked?: { view: boolean; type: boolean }) {
  const rights = asked ?? { view: true, type: true };
  const changes = new Set<() => void>();
  const window = { focus: vi.fn(), answer: vi.fn(async () => {}), remove: vi.fn() };
  let viewer: Viewer | undefined;
  const made = setup({
    access: {
      decide: (_who, action, on) =>
        on.kind === 'session' &&
        on.session === 'shared' &&
        (action === 'view' ? rights.view : action === 'type' ? rights.type : true)
          ? { ok: true, files: 'filtered' }
          : { ok: false, error: 'no_access' },
      apply: async () => ({ ok: true, value: undefined }),
      onChanged: (run) => {
        changes.add(run);
        return () => changes.delete(run);
      },
    },
    viewers: {
      add(one) {
        viewer = one;
        return window;
      },
    },
    ...over,
  });
  if (!viewer) throw new Error('No window was offered');
  return { ...made, viewer, window, rights };
}
const opened = (file: string) =>
  ({
    type: 'openFileInEditor',
    sessionId: 'shared',
    path: file,
    source: 'mcp',
    focus: true,
  }) as const;

it('takes a client’s word that it is a window, strictly, and tells nobody', async () => {
  const s = shown();
  await s.post({ type: 'window:focus', focused: true });
  await s.post({ type: 'window:focus', focused: true, title: 'what I look at' });
  await s.post({ type: 'mcp:uiResult', requestId: 'r', result: { kind: 'opened' } });
  await s.post({ type: 'mcp:uiResult', requestId: 'r', result: {}, sessionId: 'shared' });
  await vi.waitFor(() => expect(s.window.answer).toHaveBeenCalled());
  expect(s.window.focus.mock.calls).toEqual([[true]]);
  expect(s.window.answer.mock.calls).toEqual([
    [{ type: 'mcp:uiResult', requestId: 'r', result: { kind: 'opened' } }],
  ]);
  expect(s.messages()).not.toContainEqual(expect.objectContaining({ type: 'window:focus' }));
  s.channel.dispose(null);
  expect(s.window.remove).toHaveBeenCalledOnce();
});

it('knows which agents the window has on screen, from what it says it shows', async () => {
  const s = shown();
  expect(s.viewer.shows('shared')).toBe(false);
  await s.post({ type: 'visible', ids: ['shared'] });
  expect(s.viewer.shows('shared')).toBe(true);
  await s.post({ type: 'visible', ids: [] });
  expect(s.viewer.shows('shared')).toBe(false);
});

it('lets a guest be shown only what they could open, and only while they may type', () => {
  const s = shown();
  const may = (session: string, ...paths: string[]) => s.viewer.may({ session, paths });
  expect(may('shared', at('a.ts'))).toBe(true);
  expect(may('shared', '.')).toBe(true);
  expect(may('shared', at('.env'))).toBe(false);
  expect(may('shared', path.join(secret, 'b.ts'))).toBe(false);
  expect(may('shared', at('link', 'b.ts'))).toBe(false);
  expect(may('private')).toBe(false);
  expect(s.viewer.owner()).toBe(false);
  s.rights.type = false;
  expect(may('shared')).toBe(false);
  s.rights.type = true;
  s.rights.view = false;
  expect(may('shared')).toBe(false);
});

it('asks again as a message leaves, and never sends one whose right is gone', async () => {
  const s = shown();
  const refused = vi.fn();
  s.viewer.send(opened(at('a.ts')), refused);
  await vi.waitFor(() => expect(s.messages()).toContainEqual(opened(at('a.ts'))));
  expect(refused).not.toHaveBeenCalled();
  s.viewer.send(opened(at('b.ts')), refused);
  s.rights.type = false;
  await vi.waitFor(() => expect(refused).toHaveBeenCalledOnce());
  expect(s.messages()).not.toContainEqual(opened(at('b.ts')));
});

// A run on GitHub shows which checks this change selects.
