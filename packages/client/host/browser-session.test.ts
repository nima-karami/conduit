import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { createTestCloud } from '@conduit/test-support/network/test-cloud';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import { createBrowserHost } from './browser-host';
import { createBrowserKeys } from './browser-keys';

afterEach(() => vi.unstubAllGlobals());
it.each(['person', 'device', 'missing', 'invalid', 'event', 'closed'])(
  'handles browser identity on %s',
  async (reason) => {
    const cloud = await createTestCloud();
    const db = new IDBFactory();
    vi.stubGlobal('indexedDB', db);
    const keys = createBrowserKeys(db);
    const person = cloud.person('Viewer');
    const cookie = cloud.signIn(person.id);
    let release = () => {};
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const arrived = vi.fn();
    const reads = vi.fn();
    const fetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      if (url.pathname === '/v2/directory' || url.pathname === '/v2/preferences') reads();
      const headers = new Headers(init.headers);
      if (init.credentials === 'same-origin') headers.set('cookie', cookie);
      headers.set('origin', cloud.origin);
      const res = await fetch(url, { ...init, headers });
      if (url.pathname !== '/v2/admissions' || reason === 'event' || reason === 'missing')
        return res;
      const result = await res.json();
      if (reason === 'closed') {
        arrived();
        await delayed;
      } else result.value[reason] = crypto.randomUUID();
      return Response.json(result);
    });
    const old = crypto.randomUUID();
    if (reason === 'missing') {
      await keys.create('client');
      await keys.adopt(old);
    }
    let started = false;
    const accept = vi.fn();
    let event: Parameters<NetworkPeer['onEvent']>[0] = () => {};
    const close = vi.fn();
    const connect = vi.fn(() => ({
      device: crypto.randomUUID(),
      state: () =>
        reason === 'closed' && !started ? ('connecting' as const) : ('online' as const),
      accept,
      open: vi.fn(),
      close,
      onState: () => vi.fn(),
      onEvent(cb: typeof event) {
        const previous = event;
        event = (e) => {
          previous(e);
          cb(e);
        };
        return () => {};
      },
    }));
    try {
      const host = await createBrowserHost({
        origin: cloud.origin,
        version: '1.0.0',
        loadPeer: async () => connect,
        install: () => () => {},
        events: { closeViews: vi.fn() },
      });
      try {
        expect(host.network.origin).toBe(cloud.origin);
        if (reason === 'closed') {
          started = true;
          event({
            t: 'directory',
            from: 1,
            to: 2,
            changed: {},
            removed: { machines: [], sessions: [], spaces: [], people: [], networks: [] },
          });
          await vi.waitFor(() => expect(arrived).toHaveBeenCalledTimes(2));
          await host.close();
          release();
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(reads).not.toHaveBeenCalled();
          expect(await keys.load()).toBeTruthy();
          return;
        }
        if (reason === 'missing' || reason === 'invalid') {
          await vi.waitFor(() =>
            expect(host.network.status()).toBe(reason === 'missing' ? 'online' : 'offline'),
          );
          const current = await keys.load();
          expect(current).toBeTruthy();
          expect(current?.id).not.toBe(old);
          return;
        }
        if (reason === 'event') {
          await vi.waitFor(() => expect(host.network.status()).toBe('online'));
          const reject = vi.fn();
          accept.mock.calls[0][0]({}, { close: reject });
          expect(reject).toHaveBeenCalledWith('no_access');
          event({ t: 'signed-out' });
        }
        await vi.waitFor(() => expect(host.network.status()).toBe('signed-out'));
        await vi.waitFor(async () => expect(await keys.load()).toBeNull());
      } finally {
        await host.close();
      }
    } finally {
      await cloud.close();
    }
  },
);
