import { afterEach, expect, it, vi } from 'vitest';
import { createRemoteAgents } from '../../server/network/remote-agents';
import type { AgentOp, LinkFrame } from '../../src/contracts/link-protocol';

const rename = { op: 'rename', sessionId: 'session-1', name: 'Build' } as const;
const start: AgentOp = {
  op: 'start',
  agentId: 'claude',
  folder: '/work',
  roots: [],
  name: null,
  space: null,
  confirm: { guests: [], rules: [] },
  brief: { kind: 'agent' },
};
const answer = { t: 'agent.res', id: 'attempt', ok: true, result: { op: 'rename' } } as const;

function fixture(initialMinor: number | null = 14) {
  vi.useFakeTimers();
  const send = vi.fn<(machineId: string, frame: LinkFrame) => boolean | null>(() => true);
  let minor = initialMinor;
  const client = createRemoteAgents({
    peerMinor: () => minor,
    send,
    after: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  });
  return {
    client,
    send,
    setMinor: (n: number | null) => {
      minor = n;
    },
  };
}
afterEach(() => vi.useRealTimers());

it('refuses a legacy or absent control peer without sending', async () => {
  const { client, send, setMinor } = fixture(13);
  await expect(client.request('peer', 'attempt', rename)).resolves.toMatchObject({
    error: 'peer_incompatible',
  });
  setMinor(null);
  await expect(client.request('peer', 'attempt', rename)).resolves.toMatchObject({
    error: 'peer_unreachable',
  });
  expect(send).not.toHaveBeenCalled();
});

it('accepts only the matching machine, attempt and operation', async () => {
  const { client, send } = fixture();
  const result = client.request('peer', 'attempt', rename);
  const settled = vi.fn();
  void result.then(settled);
  client.result('different', answer);
  client.result('peer', { ...answer, id: 'unknown' });
  client.result('peer', { ...answer, result: { op: 'move' } });
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();
  client.result('peer', answer);
  await expect(result).resolves.toEqual({ ok: true, result: { op: 'rename' } });
  expect(send).toHaveBeenCalledWith('peer', { t: 'agent.req', id: 'attempt', op: rename });
});

it.each([
  [rename, 15_000],
  [start, 30_000],
] as const)('times out $op at %i ms', async (op, timeout) => {
  const { client } = fixture();
  const result = client.request('peer', 'attempt', op);
  const settled = vi.fn();
  void result.then(settled);
  await vi.advanceTimersByTimeAsync(timeout - 1);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toMatchObject({ error: 'no_answer' });
});

it('ends pending work on link loss and reuses the attempt id on an explicit retry', async () => {
  const { client, send } = fixture();
  const first = client.request('peer', 'attempt', rename);
  client.linkDown('peer');
  await expect(first).resolves.toMatchObject({ error: 'peer_unreachable' });
  expect(vi.getTimerCount()).toBe(0);
  const retry = client.request('peer', 'attempt', rename);
  client.result('peer', answer);
  await expect(retry).resolves.toMatchObject({ ok: true });
  expect(send).toHaveBeenCalledTimes(2);
});

it('waits for an answer when the outbound buffer is under pressure', async () => {
  const { client, send } = fixture();
  send.mockReturnValue(false);
  const reply = client.request('peer', 'attempt', rename);
  client.result('peer', answer);
  await expect(reply).resolves.toMatchObject({ ok: true });
});
