import { createCloudCaller } from '@conduit/protocol/network/cloud-caller';
import { CERTIFICATE_TYPE } from '@conduit/protocol/network/identity';
import { signJws } from '@conduit/protocol/network/verify';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import { createBrowserNotifications, registerBrowser } from './browser-host';
import { createBrowserKeys } from './browser-keys';

afterEach(() => vi.unstubAllGlobals());
it('binds only a verified certificate for this device and person', async () => {
  const origin = 'http://127.0.0.1';
  const keys = createBrowserKeys(new IDBFactory());
  const other = await createBrowserKeys(new IDBFactory()).create('client');
  const kid = 'A'.repeat(43);
  const person = crypto.randomUUID();
  const id = crypto.randomUUID();
  const cloud = createCloudCaller({ origin, token: async () => null });
  let substitute = true;
  vi.stubGlobal('fetch', async (url: URL, opts: RequestInit) => {
    const answer = (value: unknown) => Response.json({ ok: true, value });
    if (url.pathname === '/v2/keys') return answer({ keys: [{ ...other.sign, kid }] });
    const { sign, encrypt } = JSON.parse(String(opts.body));
    const iat = Date.now();
    const certificate = await signJws(
      {
        iss: origin,
        sub: id,
        person,
        kind: 'client',
        iat,
        exp: iat + 60000,
        serial: crypto.randomUUID(),
        sign: substitute ? other.sign : sign,
        encrypt,
      },
      CERTIFICATE_TYPE,
      other.signKey,
      kid,
    );
    return answer({ certificate });
  });
  const register = () => registerBrowser({ cloud, keys, origin, version: '1', person });
  await expect(register()).rejects.toThrow();
  expect(await keys.load()).toBeNull();
  substitute = false;
  expect((await register()).id).toBe(id);
  expect((await keys.load())?.id).toBe(id);
});
it.each(['granted', 'default', 'denied', 'unsupported'] as const)(
  'reads %s without requesting permission and only delivers with permission',
  (permission) => {
    const request = vi.fn(async () => 'granted' as const);
    const show = vi.fn();
    const notifications = createBrowserNotifications(() => permission, request, show);
    notifications.notify('claude-1 on Mac is waiting');
    expect(notifications.permission()).toBe(permission);
    expect(request).not.toHaveBeenCalled();
    expect(show.mock.calls).toEqual(
      permission === 'granted' ? [['claude-1 on Mac is waiting', undefined]] : [],
    );
  },
);
it('shares an open prompt and lets a dismissal be retried', async () => {
  const show = vi.fn();
  const answer = Promise.withResolvers<NotificationPermission>();
  const request = vi.fn(() => answer.promise);
  const notifications = createBrowserNotifications(() => 'default', request, show);
  const first = notifications.ask();
  const second = notifications.ask();
  expect(request).toHaveBeenCalledTimes(1);
  answer.resolve('default');
  await expect(Promise.all([first, second])).resolves.toEqual(['default', 'default']);
  await notifications.ask();
  expect(request).toHaveBeenCalledTimes(2);
});
it('binds localhost opens to one session, including socket subchannels', async () => {
  const { createBrowserPreview } = await import('./browser-host');
  const { qualify } = await import('@conduit/workspace/contracts/machine-id');
  const id = crypto.randomUUID();
  const open = vi.fn();
  const token = vi.fn(async () => ({ origin: '', token: 'approved' }));
  const preview = createBrowserPreview(open, token);
  const dev = await preview({ kind: 'localhost', session: qualify(id, 'a'), port: 5173 });
  await dev.open?.(1234);
  expect(open.mock.calls).toEqual([
    [id, 'localhost', 'a/5173'],
    [id, 'localhost', 'a/1234'],
  ]);
  await expect(dev.open?.(65536)).rejects.toThrow();
  await preview({ kind: 'preview', root: qualify(id, '/r') });
  expect(token).toHaveBeenCalledWith(id, '/r');
  expect(open).toHaveBeenLastCalledWith(id, 'preview', 'approved');
  await expect(
    preview({ kind: 'localhost', session: qualify(id, 'a/b'), port: 12 }),
  ).rejects.toThrow();
});
it('registers a recognizable browser and OS without sending the user agent', async () => {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36',
  });
  const origin = 'http://127.0.0.1';
  const fetch = vi.fn(async (_url: URL, _opts: RequestInit) =>
    Response.json({ ok: false, error: 'no_access' }),
  );
  vi.stubGlobal('fetch', fetch);
  const cloud = createCloudCaller({ origin, token: async () => null });
  await expect(
    registerBrowser({
      origin,
      cloud,
      keys: createBrowserKeys(new IDBFactory()),
      version: '1',
      person: crypto.randomUUID(),
    }),
  ).rejects.toThrow();
  expect(JSON.parse(String(fetch.mock.calls[0][1].body)).name).toBe('Chrome on Linux');
});
it('uses the approved root’s token for nested HTML documents', async () => {
  const { createBrowserPreview } = await import('./browser-host');
  const open = vi.fn();
  const issue = vi.fn();
  const machine = crypto.randomUUID();
  const token = 'a'.repeat(32);
  await createBrowserPreview(open, issue)({ kind: 'document', machine, token });
  expect(open).toHaveBeenCalledExactlyOnceWith(machine, 'preview', token);
  expect(issue).not.toHaveBeenCalled();
});
