import type { HcClient, HcNotification } from '@conduit/workspace/contracts/hc';
import { expect, it, vi } from 'vitest';
import { FakeRpcError } from '../hc-client/testing/fake-hc';
import { launch, runtimeHarness } from './testing/harness';

it('leaves a live token alone when terminal lookup finishes after detach', async () => {
  const h = await runtimeHarness();
  try {
    const ids = launch(1);
    h.tokens.add('session', ids, 'live', 'missing');
    const lookup = Promise.withResolvers<void>();
    h.fake.onCall('terminal.get', async () => {
      await lookup.promise;
      throw new FakeRpcError('not_found');
    });
    const reconciling = h.runtime.reconcile();
    await vi.waitFor(() =>
      expect(h.fake.calls.some(({ method }) => method === 'terminal.get')).toBe(true),
    );
    await h.runtime.detachStreams();
    lookup.resolve();
    await reconciling;
    expect(h.tokens.row(ids.launchId)?.state).toBe('live');
    expect(h.events.some(({ type }) => type === 'exit')).toBe(false);
  } finally {
    await h.close();
  }
});

it('finishes a token write already started by reconciliation before detach settles', async () => {
  const h = await runtimeHarness();
  try {
    const ids = launch(1);
    h.tokens.add('session', ids, 'live', 'missing');
    const entered = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const revoke = h.tokens.revoke.bind(h.tokens);
    vi.spyOn(h.tokens, 'revoke').mockImplementation(async (key) => {
      entered.resolve();
      await commit.promise;
      await revoke(key);
    });
    const reconciling = h.runtime.reconcile();
    await entered.promise;
    const detached = vi.fn();
    const barrier = Promise.resolve(h.runtime.detachStreams()).then(detached);
    await Promise.resolve();
    const finishedBeforeCommit = detached.mock.calls.length;
    commit.resolve();
    await Promise.all([reconciling, barrier]);
    expect(finishedBeforeCommit).toBe(0);
    expect(h.tokens.row(ids.launchId)).toBeUndefined();
  } finally {
    await h.close();
  }
});

it('closes a late subscription and ignores its notifications after stream detach', async () => {
  const h = await runtimeHarness();
  try {
    const close = vi.fn();
    const reply = Promise.withResolvers<Awaited<ReturnType<HcClient['subscribe']>>>();
    let notify: ((n: HcNotification) => void) | undefined;
    const subscribe = vi.spyOn(h.hc, 'subscribe').mockImplementation((_params, listener) => {
      notify = listener;
      return reply.promise;
    });
    const subscribing = h.runtime.subscribe();
    h.runtime.detachStreams();
    reply.resolve({ snapshot: [], close });
    await subscribing;
    expect(close).toHaveBeenCalledTimes(1);

    notify?.({ method: 'ended', params: { reason: 'closed' } });
    await h.runtime.subscribe();
    expect(subscribe).toHaveBeenCalledTimes(1);
  } finally {
    await h.close();
  }
});
