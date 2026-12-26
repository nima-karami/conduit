import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { PlanWatcher } from '@conduit/node-support/workbench/plan-watcher';
import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { PendingAsk } from '@conduit/workspace/contracts/server-protocol';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { createHost, type HostDeps, type WorkbenchClient } from './host';
import { hostDeps } from './host-deps.fake';
import { made } from './outbox';

const ben: Principal = { person: 'ben', device: 'phone', via: 'client' };
const own: Principal = { person: 'nima', device: 'phone', via: 'client' };
let base: string;
let shared: string;
let secret: string;
let host: ReturnType<typeof createHost>;
beforeEach(() => {
  base = realpathSync.native(testTempDir('conduit-connected-'));
  [shared, secret] = [path.join(base, 'shared'), path.join(base, 'private')];
  for (const dir of [shared, secret]) mkdirSync(dir);
});
afterEach(() => host.close());

/** Ben may use the session `shared`, the owner everything; `private` is another session here. */
function setup(over: Partial<HostDeps> = {}) {
  let may: 'write' | 'view' | 'none' = 'write';
  const viewed = path.join(base, 'viewed');
  const listeners = new Set<() => void>();
  const decided = vi.fn();
  const access: AccessCheck = {
    decide(who, action, on) {
      decided();
      if (who.person === 'nima') return { ok: true, files: 'owner' };
      const reads = action === 'view' || action === 'files.read';
      if (on.kind === 'session' && on.session === 'viewed' && reads && may !== 'none')
        return { ok: true, files: 'filtered' };
      const mine = on.kind === 'session' && on.session === 'shared' && may !== 'none';
      return mine && (may === 'write' || reads)
        ? { ok: true, files: 'filtered' }
        : { ok: false, error: 'no_access' };
    },
    apply: async () => ({ ok: true, value: undefined }),
    onChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const sessions = new Map([
    ['shared', [shared]],
    ['private', [secret]],
    ['viewed', [viewed]],
  ]);
  mkdirSync(viewed);
  const shown = new Set<() => void>();
  const answerAsk = vi.fn(async () => true);
  const askTargets = vi.fn<HostDeps['askTargets']>(() => [
    { sessionId: 'shared', path: null, folder: null, projectId: null },
  ]);
  host = createHost({
    ...hostDeps(base),
    answerAsk,
    askTargets,
    access,
    machine: () => 'm',
    sessions: {
      all: () => [...sessions.keys()],
      roots: (id) => sessions.get(id) ?? [],
      space: () => null,
    },
    shown: {
      read: () => ({ sessions: [], agents: [], projects: [] }),
      onChanged(listener) {
        shown.add(listener);
        return () => void shown.delete(listener);
      },
    },
    ...over,
  });
  function open(who: Principal | 'local') {
    const got: HostToWebview[] = [];
    const client: WorkbenchClient = host.open(who, async (m) => {
      const message = made(m);
      if (message) got.push(message);
    });
    const of = (type: HostToWebview['type']) => got.filter((m) => m.type === type);
    return { ...client, got, of };
  }
  return {
    open,
    answerAsk,
    askTargets,
    viewed,
    decided,
    listeners,
    add(session: string, folder: string) {
      sessions.set(session, [folder]);
      for (const listener of [...shown]) listener();
    },
    changed() {
      for (const listener of [...shown]) listener();
    },
    /** Access can change without a word, for example with the time. */
    quietly(next: typeof may) {
      may = next;
    },
    grant(next: typeof may) {
      may = next;
      for (const listener of [...listeners]) listener();
    },
    end(session: string) {
      sessions.delete(session);
      for (const listener of [...shown]) listener();
    },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

it('reads and changes a plan for another person, and tells the others who read it', async () => {
  const { open, grant } = setup();
  mkdirSync(path.join(shared, '.conduit', 'plans'), { recursive: true });
  writeFileSync(path.join(shared, '.conduit', 'plans', 'p.md'), 'old');
  const [phone, desktop] = [open(ben), open('local')];
  await phone.post({ type: 'plan:load', root: shared, slug: 'p' });
  // The document is followed by its comments: both have to be in before the mark is taken.
  await phone.sent();
  expect(phone.of('plan:doc')).toMatchObject([{ markdown: 'old' }]);
  expect(phone.of('plan:comments')).toHaveLength(1);
  const before = phone.got.length;
  grant('view');
  await phone.post({ type: 'plan:write', root: shared, slug: 'p', base: 'old', markdown: 'no' });
  await phone.sent();
  expect(phone.got.slice(before)).toMatchObject([{ type: 'plan:error', op: 'write' }]);
  await desktop.sent();
  expect(desktop.of('plan:doc')).toHaveLength(1);
});

it("shows nothing of another session's documents, and nothing more once access is gone", async () => {
  const { open, grant } = setup();
  const phone = open(ben);
  const load = { type: 'plan:load', slug: 'p' };
  await phone.post({ ...load, root: secret });
  await phone.sent();
  expect(phone.got).toEqual([]);
  await phone.post({ ...load, root: shared });
  await vi.waitFor(() => expect(phone.of('plan:doc')).toHaveLength(1));
  grant('none');
  const seen = phone.got.length;
  await phone.post({ ...load, root: shared });
  await phone.sent();
  expect(phone.got).toHaveLength(seen);
});

it('lets this computer change documents only in its projects', async () => {
  const { open } = setup();
  const desktop = open('local');
  const outside = path.join(base, 'elsewhere');
  mkdirSync(outside);
  const write = { type: 'plan:write', slug: 'mine', base: '', markdown: 'x' };
  await desktop.post({ ...write, root: outside });
  await desktop.post({ ...write, root: secret });
  await desktop.sent();
  expect(existsSync(path.join(outside, '.conduit'))).toBe(false);
  expect(readFileSync(path.join(secret, '.conduit', 'plans', 'mine.md'), 'utf8')).toBe('x');
});

it('takes a trust question of its own client only, and calls no other name', async () => {
  const { open } = setup();
  const [phone, mine, desktop] = [open(ben), open(own), open('local')];
  writeFileSync(path.join(shared, 'main.go'), 'package main');
  const ask = { type: 'lsp:trustRequest', path: path.join(shared, 'main.go'), languageId: 'go' };
  expect(await phone.call('lsp:trustRequest', [ask])).toEqual({ ok: false, promptId: null });
  expect(await desktop.call('lsp:trustRequest', [ask])).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(mine.of('lsp:trust')).not.toHaveLength(0));
  expect(phone.of('lsp:trust')).toEqual([]);
  const pending = (await desktop.call('lsp:trustRequest', [ask])) as { promptId: string };
  expect(typeof pending.promptId).toBe('string');
  expect(
    await phone.call('lsp:trustAnswer', [
      { type: 'lsp:trustAnswer', promptId: pending.promptId, choice: 'trust' },
    ]),
  ).toEqual({ ok: false });
  expect(await desktop.call('lsp:trustState', [{ type: 'lsp:trustState' }])).toMatchObject({
    trusted: [],
    prompt: { id: pending.promptId },
  });

  await expect(desktop.call('lsp:trustState', [ask])).rejects.toThrow('Invalid');
  await expect(desktop.call('lsp:trustState', [])).rejects.toThrow('Invalid');
});

it('says on another device what a language server is doing, only to who reads that folder', async () => {
  const { LspManager } = await import('@conduit/node-support/workbench/lsp-manager');
  const handle = vi.spyOn(LspManager.prototype, 'handle').mockResolvedValue({ ok: true });
  try {
    const { open } = setup();
    const [phone, mine] = [open(ben), open(own)];
    await mine.call('lsp:trustState', [{ type: 'lsp:trustState' }]);
    const manager = handle.mock.contexts[0];
    if (!(manager instanceof LspManager)) throw new Error('Missing manager');
    // biome-ignore lint/complexity/useLiteralKeys: it is private, and the real server isn't installed here.
    manager['deps'].broadcastStatus({
      serverKey: 'go',
      root: secret,
      languageId: 'go',
      state: 'ready',
      pid: 1,
    });
    await vi.waitFor(() => expect(mine.of('lsp:status')).toMatchObject([{ root: secret }]));
    await settle();
    expect(phone.of('lsp:status')).toEqual([]);
  } finally {
    handle.mockRestore();
  }
});

const ask = (askId: string, callerSessionId: string): PendingAsk =>
  ({ askId, callerSessionId, tool: 'close_session', args: {} }) as unknown as PendingAsk;
it('says on another device that an agent asks and how it ended, only about their sessions', async () => {
  const { open, grant } = setup();
  const [phone, desktop] = [open(ben), open('local')];
  const [a, b, c] = [ask('a', 'shared'), ask('b', 'private'), ask('c', 'shared')];
  host.asks.changed([a, b]);
  await phone.post({ type: 'visible', ids: [] });
  await vi.waitFor(() =>
    expect(phone.of('mcp:asksSnapshot')).toEqual([{ type: 'mcp:asksSnapshot', asks: [a] }]),
  );
  host.asks.changed([a, b, c]);
  await vi.waitFor(() =>
    expect(phone.of('mcp:ask')).toMatchObject([{ askId: 'a' }, { askId: 'c' }]),
  );
  // The engine takes it off the list first and says why right after.
  host.asks.changed([b, c]);
  host.asks.closed({
    type: 'mcp:askClosed',
    askId: 'a',
    callerSessionId: 'shared',
    outcome: 'expired',
  });
  host.asks.changed([]);
  await settle();
  const closed = phone.of('mcp:askClosed');
  expect(closed).toMatchObject([
    { askId: 'a', outcome: 'expired' },
    { askId: 'c', outcome: 'answered' },
  ]);
  // Desktop hears about its asks from the engine itself.
  expect(desktop.got).toEqual([]);
  grant('none');
  host.asks.changed([a]);
  await settle();
  expect(phone.of('mcp:ask')).toHaveLength(2);
  grant('write');
  await settle();
  // Who may only look can't answer, so it isn't on their screen either.
  grant('view');
  await settle();
  const lists = phone.of('mcp:asksSnapshot').flatMap((m) => ('asks' in m ? [m.asks] : []));
  expect(lists.slice(-2)).toEqual([[a], []]);
});

it('takes a question off another device once access is gone, however it came there', async () => {
  const { open, grant } = setup();
  const phone = open(ben);
  await phone.post({ type: 'visible', ids: [] });
  await settle();
  host.asks.changed([ask('a', 'shared')]);
  await vi.waitFor(() => expect(phone.of('mcp:ask')).toHaveLength(1));
  grant('none');
  await vi.waitFor(() =>
    expect(phone.of('mcp:asksSnapshot').at(-1)).toEqual({ type: 'mcp:asksSnapshot', asks: [] }),
  );
  const seen = phone.got.length;
  host.asks.changed([]);
  await settle();
  expect(phone.got).toHaveLength(seen);
});

it('takes it off also when access went without a word, at the next change of a session', async () => {
  const { open, quietly, changed } = setup();
  const phone = open(ben);
  host.asks.changed([ask('a', 'shared')]);
  await vi.waitFor(() => expect(phone.of('mcp:ask')).toHaveLength(1));
  quietly('none');
  changed();
  await vi.waitFor(() =>
    expect(phone.of('mcp:asksSnapshot')).toEqual([{ type: 'mcp:asksSnapshot', asks: [] }]),
  );
});

it('asks nobody who may only look', async () => {
  const { open, grant } = setup();
  grant('view');
  const phone = open(ben);
  host.asks.changed([ask('a', 'shared')]);
  await phone.post({ type: 'visible', ids: [] });
  await settle();
  expect(JSON.stringify(phone.got)).not.toContain('askId');
  grant('write');
  await vi.waitFor(() =>
    expect(phone.of('mcp:asksSnapshot').at(-1)).toMatchObject({ asks: [{ askId: 'a' }] }),
  );
});

it('gives the questions again to who asks again', async () => {
  const { open } = setup();
  const phone = open(ben);
  host.asks.changed([ask('a', 'shared')]);
  await phone.post({ type: 'visible', ids: [] });
  await settle();
  await phone.post({ type: 'visible', ids: [] });
  await settle();
  const lists = phone.of('mcp:asksSnapshot');
  expect(lists).toMatchObject([{ asks: [{ askId: 'a' }] }, { asks: [{ askId: 'a' }] }]);
});

describe('a question about what is not shared', () => {
  const typing = {
    ...ask('a', 'shared'),
    tool: 'send_input',
    args: { session: 'codex-9', text: 'my password' },
    summary: {
      tool: 'send_input',
      target: 'codex-9',
      label: 'Payroll',
      home: '/home/me/payroll',
      text: 'my password',
      keys: ['ctrl+c'],
    },
  } as unknown as PendingAsk;
  const on = (sessionId: string | null, file: string | null) => ({
    sessionId,
    path: file,
    folder: null,
    projectId: null,
  });
  const SECRETS = /codex-9|payroll|password/i;

  it.each([
    ['another session', () => [on('private', null)]],
    ['one of several sessions', () => [on('shared', null), on('private', null)]],
    ['a folder outside', () => [on(null, secret)]],
    ['a secret inside', () => [on(null, path.join(shared, '.env'))]],
    ['something unknown', () => null],
    ['nothing the engine could find', () => []],
  ])('comes without names, paths and text: %s', async (_, targets) => {
    const { open, askTargets } = setup();
    askTargets.mockImplementation(targets);
    const [phone, mine] = [open(ben), open(own)];
    host.asks.changed([typing]);
    await vi.waitFor(() => expect(phone.of('mcp:ask')).toHaveLength(1));
    expect(phone.of('mcp:ask')).toMatchObject([
      { askId: 'a', callerSessionId: 'shared', args: {}, summary: { keys: ['ctrl+c'] } },
    ]);
    await phone.post({ type: 'visible', ids: [] });
    await vi.waitFor(() => expect(phone.of('mcp:asksSnapshot')).toHaveLength(1));
    expect(JSON.stringify(phone.got)).not.toMatch(SECRETS);
    await vi.waitFor(() => expect(mine.of('mcp:ask')).toEqual([{ type: 'mcp:ask', ...typing }]));
  });

  it('comes whole for a file of a project that is shared by way of a link', async () => {
    const link = path.join(base, 'by-link');
    symlinkSync(shared, link, 'junction');
    const { open, askTargets, add, listeners } = setup();
    add('shared', link);
    for (const listener of [...listeners]) listener();
    askTargets.mockReturnValue([on(null, path.join(shared, 'a.ts'))]);
    const phone = open(ben);
    host.asks.changed([{ ...typing, grantable: true }]);
    await vi.waitFor(() =>
      expect(phone.of('mcp:ask')).toEqual([{ type: 'mcp:ask', ...typing, grantable: true }]),
    );
    // A link in the project to a file outside it.
    writeFileSync(path.join(base, 'outside.ts'), '');
    symlinkSync(path.join(base, 'outside.ts'), path.join(shared, 'way-out.ts'));
    askTargets.mockReturnValue([on(null, path.join(link, 'way-out.ts'))]);
    host.asks.changed([{ ...typing, askId: 'b', grantable: true }]);
    await vi.waitFor(() =>
      expect(phone.of('mcp:ask').at(-1)).toMatchObject({ askId: 'b', grantable: false }),
    );
  });

  it('can be allowed once only by who sees it without its names, and always by its owner', async () => {
    const { open, askTargets, answerAsk } = setup();
    askTargets.mockReturnValue([on('private', null)]);
    const [phone, mine] = [open(ben), open(own)];
    host.asks.changed([{ ...typing, grantable: true }]);
    await vi.waitFor(() => expect(phone.of('mcp:ask')).toMatchObject([{ grantable: false }]));
    await vi.waitFor(() => expect(mine.of('mcp:ask')).toMatchObject([{ grantable: true }]));
    const answer = { type: 'mcp:askAnswer', askId: 'a' };
    await phone.post({ ...answer, answer: 'always' });
    await phone.sent();
    expect(answerAsk).not.toHaveBeenCalled();
    expect(phone.of('error')).toEqual([{ type: 'error', message: expect.stringMatching(/once/) }]);
    // The card went away with that answer, so it comes again.
    const shown = expect.objectContaining({ askId: 'a', grantable: false });
    expect(phone.of('mcp:ask')).toEqual([shown, shown]);
    expect(mine.of('mcp:ask')).toHaveLength(1);
    await phone.post({ ...answer, answer: 'approve' });
    await mine.post({ ...answer, answer: 'always' });
    expect(answerAsk.mock.calls).toEqual([
      ['a', 'approve', ben],
      ['a', 'always', own],
    ]);
  });

  it('can be allowed always by a guest who sees all of it', async () => {
    const { open, askTargets, answerAsk } = setup();
    askTargets.mockReturnValue([on('shared', null)]);
    const phone = open(ben);
    host.asks.changed([{ ...typing, grantable: true }]);
    await vi.waitFor(() => expect(phone.of('mcp:ask')).toMatchObject([{ grantable: true }]));
    await phone.post({ type: 'mcp:askAnswer', askId: 'a', answer: 'always' });
    expect(answerAsk).toHaveBeenCalledExactlyOnceWith('a', 'always', ben);
  });

  it('comes whole when everything it names is shared', async () => {
    const { open, askTargets } = setup();
    askTargets.mockReturnValue([on('shared', null), on(null, path.join(shared, 'a.txt'))]);
    const phone = open(ben);
    host.asks.changed([typing]);
    await vi.waitFor(() => expect(phone.of('mcp:ask')).toEqual([{ type: 'mcp:ask', ...typing }]));
  });
});

it('gives an agent the first answer from another device, and tells who came too late', async () => {
  const { open, answerAsk } = setup();
  const [phone, mine] = [open(ben), open(own)];
  host.asks.changed([ask('a', 'shared'), ask('b', 'shared')]);
  const approve = { type: 'mcp:askAnswer', askId: 'a', answer: 'approve' };
  await phone.post(approve);
  expect(answerAsk).toHaveBeenCalledExactlyOnceWith('a', 'approve', ben);
  expect(phone.of('error')).toEqual([]);
  host.asks.changed([ask('b', 'shared')]);
  await mine.post({ ...approve, answer: 'deny' });
  // The engine can know it a moment before the list does.
  answerAsk.mockResolvedValueOnce(false);
  await mine.post({ ...approve, askId: 'b' });
  await mine.sent();
  expect(answerAsk).toHaveBeenCalledTimes(2);
  const late = { type: 'error', message: expect.stringMatching(/already/) };
  expect(mine.of('error')).toEqual([late, late]);
  await expect(phone.post({ ...approve, askId: 'b', answer: 'yes' })).rejects.toThrow('Invalid');
  expect(answerAsk).toHaveBeenCalledTimes(2);
});

it('leaves no listener behind when a client and then the host close', () => {
  const { open, listeners } = setup();
  const all = listeners.size;
  const phone = open(ben);
  expect(listeners.size).toBeGreaterThan(all);
  phone.close();
  expect(listeners.size).toBe(all);
  host.close();
  expect(listeners.size).toBe(0);
});

it('changes no document in a session one may only look at, whatever one may do in another', async () => {
  const { open, viewed } = setup();
  const phone = open(ben);
  const write = { type: 'plan:write', slug: 'p', base: '', markdown: 'mine' };
  await phone.post({ ...write, root: viewed });
  await phone.sent();
  expect(phone.got).toMatchObject([{ type: 'plan:error', op: 'write' }]);
  expect(existsSync(path.join(viewed, '.conduit'))).toBe(false);
});

it("neither shows nor writes a document in this engine's own folder, even inside a project", async () => {
  const profile = path.join(shared, 'profile');
  const { open } = setup({ userData: profile });
  const phone = open(ben);
  mkdirSync(profile);
  const write = { type: 'plan:write', slug: 'mine', base: '', markdown: 'x' };
  await phone.post({ type: 'plan:load', root: profile, slug: 'mine' });
  await phone.post({ ...write, root: profile });
  await phone.sent();
  expect(phone.of('plan:doc')).toEqual([]);
  expect(readdirSync(profile)).toEqual([]);
  await phone.post({ ...write, root: shared });
  await vi.waitFor(() => expect(readdirSync(shared)).toContain('.conduit'));
});

it('watches the plans of who is here, follows their folders and access, and stops at the end', async () => {
  const watched = vi.spyOn(PlanWatcher.prototype, 'reconcile');
  const stopped = vi.spyOn(PlanWatcher.prototype, 'stop');
  try {
    const { open, viewed, grant, add, end, changed, decided } = setup();
    open(ben);
    const last = () => [...(watched.mock.lastCall?.[0] ?? [])].sort();
    await vi.waitFor(() => expect(last()).toEqual([shared, viewed].sort()));
    grant('none');
    await vi.waitFor(() => expect(last()).toEqual([]));
    grant('view');
    await vi.waitFor(() => expect(last()).toEqual([shared, viewed].sort()));
    end('viewed');
    await vi.waitFor(() => expect(last()).toEqual([shared]));
    add('viewed', viewed);
    await vi.waitFor(() => expect(last()).toEqual([shared, viewed].sort()));
    decided.mockClear();
    changed();
    await settle();
    expect(decided).not.toHaveBeenCalled();
    host.close();
    expect(stopped).toHaveBeenCalled();
  } finally {
    watched.mockRestore();
    stopped.mockRestore();
  }
});

it.skipIf(process.platform === 'win32')(
  'lets this computer write nothing outside its projects through a link in one',
  async () => {
    const { open } = setup();
    const outside = path.join(base, 'elsewhere');
    mkdirSync(outside);
    symlinkSync(outside, path.join(shared, 'link'));
    const desktop = open('local');
    const write = { type: 'plan:write', slug: 'p', base: '', markdown: 'x' };
    await desktop.post({ ...write, root: path.join(shared, 'link') });
    await desktop.sent();
    expect(desktop.of('plan:error')).toHaveLength(1);
    expect(readdirSync(outside)).toEqual([]);
  },
);

it('looks for plans once for changes that come together', async () => {
  const reconcile = vi.spyOn(PlanWatcher.prototype, 'reconcile');
  try {
    const { open, grant } = setup();
    for (let i = 0; i < 5; i++) open(ben);
    await vi.waitFor(() => expect(reconcile).toHaveBeenCalled());
    reconcile.mockClear();
    for (let i = 0; i < 10; i++) grant(i % 2 ? 'write' : 'view');
    await settle();
    await settle();
    expect(reconcile).toHaveBeenCalledOnce();
  } finally {
    reconcile.mockRestore();
  }
});

it('stops the language servers of a session whose folders went', async () => {
  const { LspManager } = await import('@conduit/node-support/workbench/lsp-manager');
  const dropped = vi.spyOn(LspManager.prototype, 'dropDocument');
  try {
    const { open, end } = setup();
    const file = path.join(secret, 'main.go');
    writeFileSync(file, 'package main');
    await open(own).call('lsp:open', [
      { type: 'lsp:open', path: file, languageId: 'go', version: 1, text: '' },
    ]);
    expect(dropped).not.toHaveBeenCalled();
    end('private');
    await vi.waitFor(() => expect(dropped).toHaveBeenCalledWith(expect.any(Number), file));
  } finally {
    dropped.mockRestore();
  }
});
