import { createTestCloud } from '@conduit/test-support/network/test-cloud';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import { createBrowserHost } from './browser-host';
import { createBrowserKeys } from './browser-keys';

afterEach(() => vi.unstubAllGlobals());
it('keeps a browser signed in when its admission ended while the computer slept', async () => {
  const cloud = await createTestCloud();
  try {
    const person = cloud.person('Ana');
    const cookie = cloud.signIn(person.id);
    const factory = new IDBFactory();
    vi.stubGlobal('indexedDB', factory);
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', (url: URL, init: RequestInit) => {
      const headers = new Headers(init.headers);
      if (!headers.has('authorization')) headers.set('cookie', cookie);
      headers.set('origin', cloud.origin);
      return original(url, { ...init, headers });
    });
    const host = await createBrowserHost({
      origin: cloud.origin,
      version: '1.0.0',
      loadPeer: async () => () => ({
        device: crypto.randomUUID(),
        state: () => 'online',
        open: vi.fn(),
        accept: vi.fn(),
        close: vi.fn(),
        onState: () => vi.fn(),
        onEvent: () => vi.fn(),
      }),
      events: { closeViews: vi.fn() },
      install: () => vi.fn(),
    });
    await vi.waitFor(() => expect(host.network.status()).toBe('online'));
    const device = await createBrowserKeys(factory).load();
    if (!device) throw Error('No device');
    cloud.endAdmissions(device.id);
    expect((await host.network.cloud.call('GET directory')).ok).toBe(true);
    expect(host.network.status()).toBe('online');
    expect((await createBrowserKeys(factory).load())?.id).toBe(device.id);
    await host.close();
  } finally {
    await cloud.close();
  }
});
