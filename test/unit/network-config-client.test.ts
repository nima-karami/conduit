import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConfigClient } from '../../server/network/config-client';

afterEach(() => vi.useRealTimers());

function harness() {
  vi.useFakeTimers();
  const send = vi.fn(() => true);
  const emit = vi.fn();
  const peer = vi.fn((): { state: 'up' | 'down' | 'revoked'; minor: number | null } => ({
    state: 'up',
    minor: 15,
  }));
  const client = createConfigClient({
    peer,
    send,
    emit,
    newId: () => 'request-1',
    after: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  });
  return { client, peer, send, emit };
}

describe('requesting linked-machine configuration', () => {
  it('refuses an older peer before sending', async () => {
    const h = harness();
    h.peer.mockReturnValue({ state: 'up', minor: 14 });
    await expect(h.client.request('peer', { op: 'launchers.get' })).resolves.toMatchObject({
      error: 'peer_incompatible',
    });
    expect(h.send).not.toHaveBeenCalled();
  });

  it('ends pending requests on disconnect immediately and reports revocation', async () => {
    const h = harness();
    const pending = h.client.request('peer', { op: 'launchers.get' });
    h.client.linkDown('peer');
    await expect(pending).resolves.toMatchObject({ error: 'peer_unreachable' });
    expect(vi.getTimerCount()).toBe(0);
    h.peer.mockReturnValue({ state: 'revoked', minor: null });
    await expect(h.client.request('peer', { op: 'launchers.get' })).resolves.toMatchObject({
      error: 'peer_revoked',
    });
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    { op: { op: 'launchers.get' } as const, timeout: 15_000 },
    { op: { op: 'setup.apply', planId: 'plan' } as const, timeout: 60_000 },
  ])('times out $op.op once at $timeout ms', async ({ op, timeout }) => {
    const h = harness();
    const pending = h.client.request('peer', op);
    await vi.advanceTimersByTimeAsync(timeout - 1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ error: 'no_answer' });
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('matches the answer to the machine, request, and result type', async () => {
    const h = harness();
    const pending = h.client.request('peer', { op: 'launchers.get' });
    const result = { op: 'launchers', rev: 'rev', launchers: [], agents: [] } as const;
    const frame = {
      t: 'config.res',
      ok: true,
      id: 'request-1',
      result: { ...result, launchers: [], agents: [] },
    } as const;
    h.client.result('other', frame);
    h.client.result('peer', { ...frame, id: 'other' });
    h.client.result('peer', { ...frame, result: { op: 'setupApplied', results: [] } });
    expect(vi.getTimerCount()).toBe(1);
    h.client.result('peer', frame);
    await expect(pending).resolves.toEqual({ ok: true, result });
    expect(vi.getTimerCount()).toBe(0);
  });
});
