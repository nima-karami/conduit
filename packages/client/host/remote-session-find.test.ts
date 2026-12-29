import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { FindRequest } from '@conduit/workspace/contracts/find';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRemoteCalls, createRemoteSession, type RemotePeer } from './remote-session';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const start: FindRequest = { do: 'start', id: 's', query: { kind: 'terminal', term: 'x' } };
const stop: FindRequest = { do: 'stop', id: 's' };
const reply = { hits: [], end: 'all', skipped: 0 };

function setup(answer: unknown = reply) {
  const sent: { id: string; call?: string; args?: unknown[]; post?: { type: string } }[] = [];
  const channels: { say(body: object): void; drop(): void }[] = [];
  const open = vi.fn(async () => {
    let message: (body: string) => void = () => {};
    let closed: (code?: string) => void = () => {};
    const say = (body: object) => message(JSON.stringify(body));
    channels.push({ say, drop: () => closed('machine_offline') });
    return {
      onMessage: (listener: typeof message) => {
        message = listener;
      },
      onClose: (listener: typeof closed) => {
        closed = listener;
      },
      send: async (body: string) => {
        const call = JSON.parse(body);
        sent.push(call);
        if (call.call === 'find') say({ id: call.id, ok: true, value: answer });
      },
      close() {},
    };
  });
  const emitted: unknown[] = [];
  const session = createRemoteSession('m', { open } as unknown as RemotePeer, {
    emit(message) {
      emitted.push(message);
    },
    owner: () => true,
    workbench() {},
    end() {},
    terminal() {},
    typing() {},
  });
  const calls = createRemoteCalls(session.invoke);
  const state = async (more: object = { finds: true }) => {
    channels.at(-1)?.say({ message: { type: 'state', sessions: [], ...more } });
    await vi.advanceTimersByTimeAsync(0);
  };
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const asked = () => sent.flatMap((call) => call.call ?? []);
  const posted = () => sent.flatMap((call) => call.post?.type ?? []);
  /** What became of a request, without waiting for it. */
  const find = (request: FindRequest = start) =>
    calls.find(request).then(
      (value) => ({ value }),
      (error: unknown) => ({ code: error instanceof ChannelClosed ? error.code : error }),
    );
  return { session, calls, open, channels, state, settle, asked, posted, find, emitted };
}

it('waits for the first state of a connection before it asks', async () => {
  const s = setup();
  const found = s.find();
  await s.settle();
  // Only what every version answers, so that the machine sends its state.
  expect(s.asked()).toEqual(['lsp:statusSnapshot']);
  await s.state();
  expect(await found).toEqual({ value: reply });
  expect(s.asked()).toEqual(['lsp:statusSnapshot', 'find']);
  expect(await s.find()).toEqual({ value: reply });
  expect(s.asked()).toEqual(['lsp:statusSnapshot', 'find', 'find']);
});

it('says that a machine without find needs an update, and sends it none', async () => {
  const s = setup();
  const found = s.find();
  await s.settle();
  await s.state({});
  expect(await found).toEqual({ code: 'machine_needs_update' });
  expect(await s.find()).toEqual({ code: 'machine_needs_update' });
  expect(s.asked()).toEqual(['lsp:statusSnapshot']);
});

it('learns again after the connection dropped', async () => {
  const s = setup();
  const first = s.find();
  await s.settle();
  await s.state({});
  await first;
  s.channels[0].drop();
  const again = s.find();
  await s.settle();
  await s.state();
  expect(await again).toEqual({ value: reply });
});

it('gives up after 5 s in all', async () => {
  const s = setup();
  let found: object | undefined;
  void s.find().then((result) => {
    found = result;
  });
  await vi.advanceTimersByTimeAsync(4999);
  expect(found).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(found).toEqual({ code: 'timeout' });
});

it('fails as offline when the connection drops while it waits', async () => {
  const s = setup();
  const found = s.find();
  await s.settle();
  s.channels[0].drop();
  expect(await found).toEqual({ code: 'machine_offline' });
});

it('refuses a reply of another shape', async () => {
  const s = setup({ hits: [{ kind: 'terminal' }], skipped: 0 });
  const found = s.find();
  await s.settle();
  await s.state();
  expect(await found).toEqual({ code: 'invalid' });
});

it('never opens a connection for a stop', async () => {
  const s = setup();
  expect(await s.find(stop)).toEqual({ value: { hits: [], end: 'stopped', skipped: 0 } });
  expect(s.open).not.toHaveBeenCalled();
});

it('does not send a search that was stopped while it waited', async () => {
  const s = setup();
  const found = s.find();
  await s.settle();
  await s.find(stop);
  await s.state();
  expect(await found).toEqual({ value: { hits: [], end: 'stopped', skipped: 0 } });
  expect(s.asked()).toEqual(['lsp:statusSnapshot']);
});

it.each([
  ['a machine that can be searched', { finds: true }, 1],
  ['an older machine', {}, 0],
])('tells %s that a terminal was cleared', async (_, more, times) => {
  const s = setup();
  const found = s.find();
  await s.settle();
  await s.state(more);
  await found;
  s.session.post({ type: 'term:cleared', sessionId: 't' });
  await s.settle();
  expect(s.posted().filter((type) => type === 'term:cleared')).toHaveLength(times);
});

it('sends the quieting calls only to a machine that says it takes them', async () => {
  const t = setup();
  const quiet = { type: 'attention:quiet', target: { sessionId: 's' }, until: null } as const;
  void t.find();
  await t.settle();
  await t.state({ finds: true });
  t.session.post(quiet);
  t.session.post({ type: 'mcp:markRead', messageIds: ['m'] });
  await t.settle();
  expect(t.posted()).toEqual(['mcp:markRead']);
  await t.state({ finds: true, quiets: true });
  t.session.post(quiet);
  await t.settle();
  expect(t.posted()).toEqual(['mcp:markRead', 'attention:quiet']);
});

it('answers Mark all read for a machine that does not take it', async () => {
  const t = setup();
  void t.find();
  await t.settle();
  await t.state({ finds: true });
  t.session.post({ type: 'mcp:markAllRead', requestId: 5, upTo: '2026-12-28T10:00:00.000Z' });
  expect(t.emitted).toContainEqual({
    type: 'mcp:markAllReadResult',
    requestId: 5,
    ok: false,
    ids: [],
  });
});
