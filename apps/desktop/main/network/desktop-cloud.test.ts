import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectNetworkPeer } from '@conduit/protocol/network/connect-peer';
import { createTestCloud } from '@conduit/test-support/network/test-cloud';
import { expect, it, vi } from 'vitest';
import { createDesktopKeys } from './desktop-keys';
import { createDesktopNetwork } from './index';
import { removalStore } from './removal';

it('signs in through the test Cloud, exchanges a sealed message and signs out without removing the engine', async () => {
  const cloud = await createTestCloud();
  try {
    const person = cloud.person('Test');
    const machine = await cloud.device(person.id, 'engine');
    const other = cloud.connect(machine);
    const received = vi.fn();
    other.accept((_from, ch) =>
      ch.onMessage((body) => {
        received(body);
      }),
    );
    const keys = createDesktopKeys({ storage: null, file: 'unused' });
    const leave = vi.fn();
    const open = vi.fn(async (_url: string) => {});
    const desktop = await createDesktopNetwork({
      origin: cloud.origin,
      version: '1.0.0',
      system: 'linux',
      keys,
      connect: connectNetworkPeer,
      register: () => true,
      onOpenUrl: () => vi.fn(),
      open,
      focus: vi.fn(),
      engine: {
        'network.state': async () => ({
          ok: true,
          value: {
            state: 'connected',
            machine: machine.id,
            person: person.id,
            origin: cloud.origin,
          },
        }),
        'network.join': vi.fn(),
        'network.adopt': vi.fn(),
        'network.leave': leave,
      },
    });
    try {
      await desktop.start();
      const id = new URL(open.mock.calls[0][0]).pathname.split('/').at(-1);
      const response = await fetch(`${cloud.origin}/v2/desktop/${id}/approve`, {
        method: 'POST',
        headers: {
          origin: cloud.origin,
          cookie: cloud.signIn(person.id),
          'content-type': 'application/json',
        },
        body: '{}',
      });
      const approval = await response.json();
      expect(approval.ok).toBe(true);
      expect(await desktop.code(approval.value.code)).toBe(true);
      await vi.waitFor(() => expect(desktop.status().connection).toBe('online'), { timeout: 8000 });
      expect((await desktop.cloud.call('GET directory')).ok).toBe(true);
      const channel = await desktop.peer()?.open(machine.id, 'rpc', 'workbench');
      await channel?.send('hello');
      expect(received).toHaveBeenCalledWith('hello');
      const device = await keys.load();
      if (!device) throw Error('No device');
      cloud.endAdmissions(device.id);
      expect((await desktop.cloud.call('GET directory')).ok).toBe(true);
      expect(desktop.status().state).toBe('signed-in');
      await desktop.signOut();
      expect(desktop.status().state).toBe('signed-out');
      expect(await keys.load()).toBeNull();
      expect(leave).not.toHaveBeenCalled();
    } finally {
      await desktop.close();
    }
  } finally {
    await cloud.close();
  }
}, 20000);
it('clears a device revoked while Desktop was closed on the next startup', async () => {
  const cloud = await createTestCloud();
  try {
    const person = cloud.person('Test');
    const device = await cloud.device(person.id, 'client');
    cloud.revoke(device.id);
    const clear = vi.fn(async () => {});
    const desktop = createDesktopNetwork({
      origin: cloud.origin,
      version: '1',
      system: 'linux',
      keys: {
        load: async () => device.keys,
        clear,
        create: vi.fn(),
        adopt: vi.fn(),
        discard: vi.fn(),
      },
      connect: connectNetworkPeer,
      register: () => true,
      onOpenUrl: () => vi.fn(),
      open: vi.fn(),
      focus: vi.fn(),
      engine: {
        'network.state': async () => ({ ok: true, value: { state: 'signed_out' } }),
        'network.adopt': vi.fn(),
        'network.join': vi.fn(),
        'network.leave': vi.fn(),
      },
    });
    try {
      await vi.waitFor(() => expect(clear).toHaveBeenCalledTimes(1), { timeout: 3000 });
      expect(desktop.status().state).toBe('signed-out');
      expect(desktop.peer()).toBeUndefined();
    } finally {
      await desktop.close();
    }
  } finally {
    await cloud.close();
  }
});

it('asks for one admission when every window needs one at the same moment', async () => {
  const cloud = await createTestCloud();
  const device = await cloud.device(cloud.person('Test').id, 'client');
  const desktop = createDesktopNetwork({
    origin: cloud.origin,
    version: '1',
    system: 'linux',
    keys: {
      load: async () => device.keys,
      clear: vi.fn(),
      create: vi.fn(),
      adopt: vi.fn(),
      discard: vi.fn(),
    },
    // It asks for one of its own.
    connect: () => {
      throw Error('no connection');
    },
    register: () => true,
    onOpenUrl: () => vi.fn(),
    open: vi.fn(),
    focus: vi.fn(),
    engine: {
      'network.state': async () => ({ ok: true, value: { state: 'signed_out' } }),
      'network.adopt': vi.fn(),
      'network.join': vi.fn(),
      'network.leave': vi.fn(),
    },
  });
  const requests = vi.spyOn(globalThis, 'fetch');
  try {
    await vi.waitFor(() => expect(desktop.status().state).toBe('signed-in'));
    const ask = () =>
      Promise.all([1, 2, 3].map(() => desktop.cloud.call('GET directory'))).then((all) =>
        all.every(({ ok }) => ok),
      );
    const admissions = () =>
      requests.mock.calls.filter(([url]) => String(url).endsWith('/v2/admissions')).length;
    expect(await ask()).toBe(true);
    expect(admissions()).toBe(1);
    cloud.endAdmissions(device.id);
    expect(await ask()).toBe(true);
    expect(admissions()).toBe(2);
  } finally {
    requests.mockRestore();
    await desktop.close();
    await cloud.close();
  }
});

it.each(['restore', 'retry', 'admission', 'invalid', 'backoff'])(
  'handles Desktop reconnect during %s',
  async (mode) => {
    const cloud = await createTestCloud();
    const person = cloud.person('Viewer');
    const previous = await cloud.device(person.id, 'client');
    const keys = createDesktopKeys({ storage: null, file: 'unused' });
    const load = vi.spyOn(keys, 'load').mockResolvedValue(previous.keys);
    const local = {
      ok: true,
      value: {
        state: 'connected',
        origin: cloud.origin,
        machine: crypto.randomUUID(),
        person: person.id,
      },
    };
    let resume = () => {};
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const state = vi.fn().mockResolvedValue(local);
    if (mode === 'backoff') {
      vi.useFakeTimers();
      state.mockRejectedValue(Error('offline'));
    }
    if (mode === 'restore' || mode === 'retry')
      state.mockImplementationOnce(async () => {
        await pending;
        if (mode === 'retry') throw Error('late failure');
        return local;
      });
    const connect = vi.fn(() => ({
      device: previous.id,
      state: () => 'online' as const,
      open: vi.fn(),
      accept: vi.fn(),
      close: vi.fn(),
      onState: vi.fn(),
      onEvent: vi.fn(),
    }));
    const open = vi.fn(async (_url: string) => {});
    const desktop = createDesktopNetwork({
      origin: cloud.origin,
      version: '1',
      system: 'linux',
      keys,
      connect,
      register: () => true,
      onOpenUrl: () => vi.fn(),
      open,
      focus: vi.fn(),
      engine: {
        'network.state': state,
        'network.adopt': vi.fn(),
        'network.join': vi.fn(),
        'network.leave': vi.fn(),
      },
    });
    const fetcher = fetch;
    let intercepted = false;
    const directory = vi.fn();
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      if (url.pathname === '/v2/directory') directory();
      const response = await fetcher(url, init);
      if (url.pathname === '/v2/admissions' && !intercepted) {
        intercepted = true;
        if (mode === 'invalid') return Response.json({ ok: true, value: {} });
        if (mode === 'admission') await pending;
      }
      return response;
    });
    try {
      if (mode === 'backoff') {
        await vi.advanceTimersByTimeAsync(0);
        let attempts = 1;
        for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
          await vi.advanceTimersByTimeAsync(delay - 1);
          expect(state).toHaveBeenCalledTimes(attempts);
          await vi.advanceTimersByTimeAsync(1);
          expect(state).toHaveBeenCalledTimes(++attempts);
        }
        return;
      }
      await vi.waitFor(() => expect(state).toHaveBeenCalledOnce());
      if (mode === 'invalid') {
        expect(await desktop.cloud.call('GET directory')).toEqual({ ok: false, error: 'invalid' });
        expect(desktop.status().state).toBe('signed-in');
        expect((await desktop.cloud.call('GET directory')).ok).toBe(true);
        return;
      }
      const request = mode === 'admission' ? desktop.cloud.call('GET directory') : null;
      if (request) await vi.waitFor(() => expect(intercepted).toBe(true));
      await desktop.signOut();
      load.mockRestore();
      expect(await keys.load()).toBeNull();
      expect(desktop.status().state).toBe('signed-out');
      if (mode === 'admission') {
        resume();
        expect(await request).toEqual({ ok: false, error: 'signed_out' });
        expect(directory).not.toHaveBeenCalled();
        return;
      }
      if (mode === 'restore') {
        await desktop.start();
        const id = new URL(open.mock.calls[0][0]).pathname.split('/').at(-1);
        const approval = await fetcher(`${cloud.origin}/v2/desktop/${id}/approve`, {
          method: 'POST',
          headers: {
            origin: cloud.origin,
            cookie: cloud.signIn(person.id),
            'content-type': 'application/json',
          },
          body: '{}',
        });
        expect(await desktop.code((await approval.json()).value.code)).toBe(true);
        await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
      }
      const schedule = vi.spyOn(globalThis, 'setTimeout');
      try {
        resume();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(schedule).not.toHaveBeenCalledWith(expect.any(Function), 1000);
      } finally {
        schedule.mockRestore();
      }
      expect(connect).toHaveBeenCalledTimes(mode === 'restore' ? 1 : 0);
      expect(state).toHaveBeenCalledTimes(mode === 'restore' ? 3 : 1);
      expect(desktop.status().failure).toBeNull();
    } finally {
      resume();
      vi.useRealTimers();
      vi.unstubAllGlobals();
      await desktop.close();
      await cloud.close();
    }
  },
  15000,
);

it.each([
  'refused',
  'unanswered',
  'lost reply',
  'lost lookup',
  'lost leave',
  'retry leave',
  'changed machine',
  'ordinary offline',
  'refused at startup',
])(
  'signing out with %s',
  async (mode) => {
    const cloud = await createTestCloud();
    const person = cloud.person('Desktop');
    const machine = await cloud.device(person.id, 'engine');
    const client = await cloud.device(person.id, 'client');
    let local: string | null = machine.id;
    let signedIn = true;
    const keys = {
      load: async () => (signedIn ? client.keys : null),
      clear: vi.fn(async () => {
        signedIn = false;
      }),
      create: vi.fn(),
      adopt: vi.fn(),
      discard: vi.fn(),
    };
    const calls: string[] = [];
    const leave = vi.fn(async () => {
      calls.push('leave');
      if (mode === 'retry leave' && calls.filter((c) => c === 'leave').length === 1)
        return { ok: false as const, error: 'machine_offline' as const };
      local = null;
      if (mode === 'lost leave') throw Error('lost');
      return { ok: true as const, value: undefined };
    });
    const dir = await mkdtemp(join(tmpdir(), 'desktop-removal-'));
    const removalFile = join(dir, 'pending');
    if (mode === 'refused at startup') {
      await removalStore(removalFile).save({
        origin: cloud.origin,
        machine: machine.id,
        person: person.id,
        client: client.id,
        step: 'queued',
      });
      const original = fetch;
      vi.stubGlobal('fetch', (url: URL, init: RequestInit) =>
        init.method === 'DELETE'
          ? Promise.resolve(Response.json({ ok: false, error: 'no_access' }))
          : original(url, init),
      );
    }
    const desktop = createDesktopNetwork({
      removalFile,
      origin: cloud.origin,
      version: '1',
      system: 'linux',
      keys,
      connect: connectNetworkPeer,
      register: () => true,
      onOpenUrl: () => vi.fn(),
      open: vi.fn(),
      focus: vi.fn(),
      engine: {
        'network.state': async () => ({
          ok: true,
          value: local
            ? { state: 'connected', origin: cloud.origin, machine: local, person: person.id }
            : { state: 'signed_out' },
        }),
        'network.adopt': vi.fn(),
        'network.join': vi.fn(),
        'network.leave': leave,
      },
    });
    try {
      await vi.waitFor(() => expect(desktop.status().connection).toBe('online'), { timeout: 8000 });
      if (mode === 'refused at startup') {
        expect(await removalStore(removalFile).load()).toBeUndefined();
        expect(leave).not.toHaveBeenCalled();
        expect(desktop.status().state).toBe('signed-in');
        return;
      }
      const peer = desktop.peer();
      const fetcher = fetch;
      let first = true;
      vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
        if (url.pathname === `/v2/devices/${machine.id}` && init.method === 'DELETE') {
          calls.push('delete');
          if (first) {
            first = false;
            if (mode === 'refused') return Response.json({ ok: false, error: 'no_access' });
            if (mode === 'unanswered') throw Error('offline');
            if (mode === 'lost reply' || mode === 'lost lookup') {
              await fetcher(url, init);
              throw Error('lost');
            }
          }
        }
        if (url.pathname === '/v2/account') {
          if (mode === 'lost lookup' && calls.at(-1) === 'delete') {
            calls.push('lookup');
            throw Error('offline');
          }
          calls.push('lookup');
        }
        if (url.pathname === '/v2/auth/sign-out') {
          calls.push('out');
          if (mode === 'ordinary offline') throw Error('offline');
        }
        return fetcher(url, init);
      });
      if (mode === 'changed machine') local = crypto.randomUUID();
      if (['refused', 'unanswered', 'changed machine', 'lost lookup'].includes(mode)) {
        if (mode === 'lost lookup') await desktop.signOut(true);
        else await expect(desktop.signOut(true)).rejects.toThrow();
        expect(desktop.status()).toMatchObject({
          state: 'signed-in',
          connection: 'online',
          machine: machine.id,
        });
        expect(desktop.peer()).toBe(peer);
        expect(keys.clear).not.toHaveBeenCalled();
        expect(leave).not.toHaveBeenCalled();
        expect(calls).not.toContain('out');
        if (mode === 'changed machine') expect(calls).toEqual([]);
      }
      const remove = !['ordinary offline', 'unanswered', 'changed machine'].includes(mode);
      const done = desktop.signOut(remove);
      if (mode === 'ordinary offline') await expect(done).rejects.toThrow();
      else await done;
      expect(desktop.status().state).toBe('signed-out');
      expect(desktop.peer()).toBeUndefined();
      expect(signedIn).toBe(false);
      expect(calls.at(-1)).toBe('out');
      if (remove) {
        expect(calls.slice(0, 2)).toEqual(['lookup', 'delete']);
        expect(local).toBeNull();
        expect(leave).toHaveBeenCalledTimes(mode === 'retry leave' ? 2 : 1);
      } else expect(leave).not.toHaveBeenCalled();
      if (mode === 'lost lookup')
        expect(calls).toEqual(['lookup', 'delete', 'lookup', 'lookup', 'leave', 'out']);
      if (mode === 'lost reply')
        expect(calls).toEqual(['lookup', 'delete', 'lookup', 'leave', 'out']);
      if (mode === 'unanswered') expect(calls).toEqual(['lookup', 'delete', 'lookup', 'out']);
    } finally {
      vi.unstubAllGlobals();
      await desktop.close();
      await rm(dir, { recursive: true, force: true });
      await cloud.close();
    }
  },
  20000,
);
it.each(['manual', 'background'])(
  'reports a full relay and retries the same Desktop peer after a place opens (%s)',
  async (mode) => {
    const cloud = await createTestCloud();
    try {
      const person = cloud.person('Test');
      const device = await cloud.device(person.id, 'client');
      const tabs = Array.from({ length: 10 }, () => cloud.connect(device));
      await vi.waitFor(() => expect(tabs.every((t) => t.state() === 'online')).toBe(true), {
        timeout: 8000,
      });
      const timers = vi.spyOn(globalThis, 'setTimeout');
      const onConnectionLimit = vi.fn();
      const clear = vi.fn(async () => {});
      const desktop = createDesktopNetwork({
        origin: cloud.origin,
        version: '1',
        system: 'linux',
        keys: {
          load: async () => device.keys,
          clear,
          create: vi.fn(),
          adopt: vi.fn(),
          discard: vi.fn(),
        },
        connect: connectNetworkPeer,
        onConnectionLimit,
        register: () => true,
        onOpenUrl: () => vi.fn(),
        open: vi.fn(),
        focus: vi.fn(),
        engine: {
          'network.state': async () => ({ ok: true, value: { state: 'signed_out' } }),
          'network.adopt': vi.fn(),
          'network.join': vi.fn(),
          'network.leave': vi.fn(),
        },
      });
      try {
        await vi.waitFor(() => expect(onConnectionLimit).toHaveBeenCalledOnce(), { timeout: 8000 });
        const peer = desktop.peer();
        expect(desktop.status()).toMatchObject({
          state: 'signed-in',
          connection: 'offline',
          failure: 'limit',
        });
        await tabs[0].close();
        const retry = onConnectionLimit.mock.calls[0][0];
        if (mode === 'background')
          expect(timers.mock.calls.some(([cb, ms]) => cb === retry && ms === 30000)).toBe(true);
        retry();
        await vi.waitFor(() => expect(desktop.status().connection).toBe('online'), {
          timeout: 8000,
        });
        expect(desktop.status().failure).toBeNull();
        expect(desktop.peer()).toBe(peer);
      } finally {
        timers.mockRestore();
        await desktop.close();
      }
    } finally {
      await cloud.close();
    }
  },
  20000,
);
