import { randomUUID } from 'node:crypto';
import { type Channel, ChannelClosed } from '@conduit/protocol/network/channel';
import type { AgentCall } from '@conduit/protocol/network/tasks';
import { afterEach, beforeEach, expect, it, type Mock, vi } from 'vitest';
import { createAgentPeers } from './agent-peers';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const there = randomUUID();
const call = (): AgentCall => ({
  id: randomUUID(),
  from: { machine: randomUUID(), session: 'lead' },
  task: null,
  body: { tool: 'send_message', to: { machine: there, session: 'worker' }, text: 'Hello' },
});
function setup() {
  const channels: { close: Mock; end(): void; answer(): void }[] = [];
  const open = vi.fn(async () => {
    let end = () => {};
    let hear = (_body: string) => {};
    let asked = '';
    const channel = {
      send: vi.fn(async (body: string) => {
        asked = JSON.parse(body).id;
      }),
      onMessage: (cb: typeof hear) => {
        hear = cb;
      },
      onClose: (cb: () => void) => {
        end = cb;
      },
      close: vi.fn(() => end()),
    };
    const answer = () => hear(JSON.stringify({ id: asked, ok: true, value: {} }));
    channels.push({ close: channel.close, end: () => end(), answer });
    return channel as unknown as Channel;
  });
  return { peers: createAgentPeers({ open }), open, channels };
}
const done = { ok: true, value: {} };

it('every call on a line that closes is answered, and the next one opens another', async () => {
  const { peers, open, channels } = setup();
  const waiting = [peers.ask(there, call()), peers.ask(there, call())];
  await vi.advanceTimersByTimeAsync(0);
  channels[0].end();
  expect(await Promise.all(waiting)).toEqual(['lost', 'lost']);
  expect(open).toHaveBeenCalledOnce();
  void peers.ask(there, call());
  expect(open).toHaveBeenCalledTimes(2);
});

it('a machine that says nothing for 75 seconds is given up', async () => {
  const { peers } = setup();
  const answered = vi.fn();
  void peers.ask(there, call()).then(answered);
  await vi.advanceTimersByTimeAsync(74_000);
  expect(answered).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(answered).toHaveBeenCalledWith('lost');
});

it('the channel of a tool closes with its answer', async () => {
  const { peers, channels } = setup();
  const answer = peers.ask(there, call(), new AbortController().signal);
  await vi.advanceTimersByTimeAsync(0);
  expect(channels[0].close).not.toHaveBeenCalled();
  channels[0].answer();
  expect(await answer).toEqual(done);
  expect(channels[0].close).toHaveBeenCalledOnce();
});

it('the 65th tool at once waits for a free channel, and a message does not', async () => {
  const { peers, open, channels } = setup();
  const { signal } = new AbortController();
  const all = Array.from({ length: 66 }, () => peers.ask(there, call(), signal));
  await vi.advanceTimersByTimeAsync(0);
  expect(open).toHaveBeenCalledTimes(64);
  void peers.ask(there, call());
  await vi.advanceTimersByTimeAsync(0);
  expect(open).toHaveBeenCalledTimes(65);
  void peers.ask(randomUUID(), call(), signal);
  await vi.advanceTimersByTimeAsync(0);
  expect(open).toHaveBeenCalledTimes(66);
  for (const place of [0, 1]) {
    channels[place].answer();
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(open).toHaveBeenCalledTimes(68);
  for (const channel of channels) channel.answer();
  expect(await Promise.all(all)).toEqual(Array(66).fill(done));
});

it('a tool that finds no free channel in time, or whose caller left, never starts', async () => {
  const { peers, open } = setup();
  const caller = new AbortController();
  const { signal } = new AbortController();
  for (let i = 0; i < 64; i++) void peers.ask(there, call(), signal);
  await vi.advanceTimersByTimeAsync(1000);
  const left = peers.ask(there, call(), caller.signal);
  caller.abort();
  expect(await left).toMatchObject({ ok: false, error: 'limit' });
  expect(open).toHaveBeenCalledTimes(64);
  // The answers of the first ones are given up at 75 seconds, which frees their places.
  const late = peers.ask(there, call(), signal);
  await vi.advanceTimersByTimeAsync(74_000);
  expect(open).toHaveBeenCalledTimes(65);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await late).toBe('lost');
});

it.each([
  ['takes too long', 75_000, false],
  ['outlasts its caller', 1000, true],
])('nothing is sent when opening the channel %s', async (_, ms, leaves) => {
  let opened = (_channel: Channel) => {};
  const open = () =>
    new Promise<Channel>((resolve) => {
      opened = resolve;
    });
  const caller = new AbortController();
  const peers = createAgentPeers({ open });
  const answered = vi.fn();
  const asked = peers.ask(there, call(), caller.signal).then(answered);
  await vi.advanceTimersByTimeAsync(ms - 1);
  expect(answered).not.toHaveBeenCalled();
  if (leaves) caller.abort();
  await vi.advanceTimersByTimeAsync(1);
  await asked;
  expect(answered).toHaveBeenCalledWith('offline');
  const channel = { send: vi.fn(), onMessage: vi.fn(), onClose: vi.fn(), close: vi.fn() };
  opened(channel as unknown as Channel);
  await vi.advanceTimersByTimeAsync(0);
  expect(channel.close).toHaveBeenCalledOnce();
  expect(channel.send).not.toHaveBeenCalled();
});

it('a caller that has left takes no place and waits for none', async () => {
  const { peers, open } = setup();
  const { signal } = new AbortController();
  for (let i = 0; i < 64; i++) void peers.ask(there, call(), signal);
  await vi.advanceTimersByTimeAsync(0);
  const answered = vi.fn();
  void peers.ask(there, call(), AbortSignal.abort()).then(answered);
  void peers.ask(randomUUID(), call(), AbortSignal.abort()).then(answered);
  await vi.advanceTimersByTimeAsync(0);
  expect(answered).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenCalledTimes(64);
});

it('a machine that is there is never called offline', async () => {
  const open = vi.fn(async () => {
    throw new ChannelClosed('limit');
  });
  const { signal } = new AbortController();
  expect(await createAgentPeers({ open }).ask(there, call(), signal)).toMatchObject({
    error: 'limit',
  });
});

it('waiting for a channel ends at 75 seconds, however long the queue is', async () => {
  const { peers, open } = setup();
  const { signal } = new AbortController();
  for (let i = 0; i < 64; i++) void peers.ask(there, call(), signal);
  await vi.advanceTimersByTimeAsync(1000);
  for (let i = 0; i < 64; i++) void peers.ask(there, call(), signal);
  const last = peers.ask(there, call(), signal);
  await vi.advanceTimersByTimeAsync(75_000);
  expect(await last).toMatchObject({ ok: false, error: 'limit' });
  expect(open).toHaveBeenCalledTimes(128);
});
