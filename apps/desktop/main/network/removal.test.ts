import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import { expect, it, vi } from 'vitest';
import { createDesktopKeys } from './desktop-keys';
import { removalStore } from './removal';
import { createSignIn } from './sign-in';

it.each(['leave', 'lookup', 'revoked', 'person', 'changed', 'shown', 'automatic', 'damaged'])(
  'finishes only the requested computer removal after %s',
  async (mode) => {
    const dir = await mkdtemp(join(tmpdir(), 'remove-'));
    const removalFile = join(dir, 'pending');
    const origin = 'https://cloud.test';
    const machine = crypto.randomUUID(),
      person = crypto.randomUUID(),
      id = crypto.randomUUID();
    const keys = createDesktopKeys({ storage: null, file: 'unused' });
    await keys.create('client');
    const identity = await keys.adopt(id);
    let connected = true,
      deleted = false,
      restarted = false,
      signedIn = true;
    const leave = vi.fn(async () => {
      if (
        (mode === 'leave' && !restarted) ||
        (mode === 'automatic' && leave.mock.calls.length <= 2)
      )
        return { ok: false as const, error: 'machine_offline' as const };
      connected = false;
      return { ok: true as const, value: undefined };
    });
    const call = vi.fn(async (route: string) => {
      if (route === 'DELETE devices/:id') {
        expect(await removalStore(removalFile).load()).toMatchObject({
          machine,
          person,
          step: 'cloud',
        });
        deleted = true;
        if (mode === 'revoked') await session.revoked();
        if (mode === 'lookup' || mode === 'person') return { ok: false, error: 'timeout' };
      }
      if (route === 'GET account') {
        if (mode === 'lookup' && deleted && !restarted)
          return { ok: false, error: 'cloud_unreachable' };
        return {
          ok: true,
          value: {
            id: mode === 'person' ? crypto.randomUUID() : person,
            devices: deleted ? [] : [{ id: machine }],
          },
        };
      }
      return { ok: true, value: {} };
    });
    const report = vi.fn();
    function create() {
      return createSignIn({
        origin,
        version: '1',
        system: 'linux',
        removalFile,
        report,
        keys: {
          load: async () => (signedIn ? identity : null),
          clear: async () => {
            signedIn = false;
          },
          create: vi.fn(),
          adopt: vi.fn(),
          discard: vi.fn(),
        },
        open: vi.fn(),
        cloud: { call } as unknown as CloudCaller,
        engine: {
          'network.state': async () => ({
            ok: true,
            value: connected
              ? {
                  state: 'connected',
                  origin,
                  person,
                  machine: deleted && mode === 'changed' ? crypto.randomUUID() : machine,
                }
              : { state: 'signed_out' },
          }),
          'network.adopt': vi.fn(),
          'network.leave': leave,
        },
      });
    }
    let session = create();
    try {
      if (mode === 'damaged') {
        await writeFile(removalFile, '');
        await session.restore();
        expect(session.state()).toBe('signed-in');
        await session.signOut();
        expect(session.state()).toBe('signed-out');
        expect(report).toHaveBeenCalledOnce();
        expect(call.mock.calls).toEqual([['POST auth/sign-out']]);
        expect(leave).not.toHaveBeenCalled();
        return;
      }
      await session.restore();
      const result = session.signOut(true, mode === 'shown' ? crypto.randomUUID() : machine);
      if (['shown', 'changed', 'person'].includes(mode)) {
        await expect(result).rejects.toMatchObject({ code: 'conflict' });
        expect(leave).not.toHaveBeenCalled();
        if (mode === 'shown') expect(call).not.toHaveBeenCalled();
        return;
      }
      if (mode === 'revoked') await result;
      else {
        await result;
        expect(await removalStore(removalFile).load()).toMatchObject({
          machine,
          step: mode === 'lookup' ? 'cloud' : 'leave',
        });
        if (mode === 'automatic')
          await vi.waitFor(
            async () => {
              expect(session.state()).toBe('signed-out');
              expect(await removalStore(removalFile).load()).toBeUndefined();
            },
            { timeout: 4000 },
          );
        else {
          session.stop();
          restarted = true;
          if (mode === 'lookup') connected = false;
          session = create();
          await session.restore();
        }
      }
      expect(connected).toBe(false);
      expect(session.state()).toBe('signed-out');
      expect(await removalStore(removalFile).load()).toBeUndefined();
      expect(call.mock.calls.filter(([r]) => r === 'DELETE devices/:id')).toHaveLength(1);
    } finally {
      session.stop();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
it.each(['', '{', '{}'])('sets a damaged removal record aside once (%j)', async (text) => {
  const dir = await mkdtemp(join(tmpdir(), 'remove-'));
  try {
    const file = join(dir, 'network-removal');
    await writeFile(file, text);
    const report = vi.fn();
    const store = removalStore(file, report);
    expect(await store.load()).toBeUndefined();
    expect(await removalStore(file, report).load()).toBeUndefined();
    expect(report).toHaveBeenCalledOnce();
    expect(report.mock.calls[0][0]).toMatchObject({ code: 'invalid' });
    const backups = await readdir(dir);
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^network-removal\.unreadable\./);
    expect(await readFile(join(dir, backups[0]), 'utf8')).toBe(text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([
  'cancel',
  'plain',
  'busy',
  'other client',
  'other machine',
  'new sign-in',
  'retry',
  'offline',
  'damaged',
  'already damaged',
])('resuming a removal respects %s', async (mode) => {
  const file = await mkdtemp(join(tmpdir(), 'pending-'));
  const removalFile = join(file, 'task');
  const store = removalStore(removalFile);
  const machine = crypto.randomUUID(),
    person = crypto.randomUUID(),
    client = crypto.randomUUID(),
    origin = 'https://cloud.test';
  const keys = createDesktopKeys({ storage: null, file: 'unused' });
  await keys.create('client');
  await keys.adopt(client);
  let offline = true;
  let current = machine;
  const call = vi.fn(async (route: string) => {
    if (route === 'GET account')
      return offline
        ? { ok: false, error: 'cloud_unreachable' }
        : { ok: true, value: { id: person, devices: [{ id: machine }] } };
    if (route === 'POST auth/sign-out' && mode === 'offline')
      return { ok: false, error: 'cloud_unreachable' };
    if (route === 'POST auth/sign-out' && mode === 'new sign-in')
      return { ok: false, error: 'timeout' };
    if (route === 'POST desktop/start')
      return {
        ok: true,
        value: { id: crypto.randomUUID(), url: origin, expiresAt: Date.now() + 60000 },
      };
    return { ok: true, value: {} };
  });
  const failed = vi.fn<() => void | Promise<void>>();
  const acknowledge = vi.fn().mockResolvedValue({ ok: true });
  const leave = vi.fn().mockResolvedValue({ ok: true });
  const state = vi.fn().mockImplementation(async () => ({
    ok: true,
    value: { state: 'connected', origin, machine: current, person },
  }));
  const notice = vi.fn();
  const session = createSignIn({
    origin,
    version: '1',
    system: 'linux',
    removalFile,
    keys,
    cloud: { call } as unknown as CloudCaller,
    open: vi.fn(),
    onRemovalPending: notice,
    onRemovalFailed: failed,
    engine: {
      'network.state': state,
      'network.leave': leave,
      'network.adopt': vi.fn(),
      'network.acknowledgeRemovalWarning': acknowledge,
    },
  });
  try {
    const task = { origin, person, machine, client, step: 'cloud' as const };
    if (mode === 'other client') await store.save({ ...task, client: crypto.randomUUID() });
    if (mode === 'busy') {
      await store.save({ ...task, step: 'leave' });
      state.mockResolvedValueOnce({ ok: false, error: 'conflict' });
    }
    await session.restore();
    if (mode === 'other client') {
      await session.signOut();
      expect(call.mock.calls).toEqual([['POST auth/sign-out']]);
      return;
    }
    if (mode === 'busy') {
      expect((await store.load())?.step).toBe('leave');
      await vi.waitFor(() => expect(leave).toHaveBeenCalledOnce(), { timeout: 4000 });
      return;
    }
    if (mode === 'new sign-in') {
      offline = false;
      await session.signOut(true, machine);
      expect(session.state()).toBe('signed-out');
      await session.start();
      await new Promise((resolve) => setTimeout(resolve, 1250));
      expect(session.state()).toBe('waiting');
      return;
    }
    if (mode === 'damaged') {
      leave.mockImplementationOnce(async () => {
        state.mockResolvedValue({ ok: true, value: { state: 'signed_out', removalFailed: true } });
        return { ok: true };
      });
      await session.signOut(true, machine);
      expect(session.state()).toBe('signed-out');
      expect(failed).toHaveBeenCalledOnce();
      return;
    }
    if (mode === 'already damaged') {
      const id = crypto.randomUUID();
      const dismissed = Promise.withResolvers<void>();
      failed.mockReturnValue(dismissed.promise);
      state.mockResolvedValue({
        ok: true,
        value: { state: 'signed_out', removalFailed: true, removalWarning: id },
      });
      await session.signOut(true, machine);
      expect(session.state()).toBe('signed-out');
      expect(await keys.load()).toBeNull();
      expect(failed).toHaveBeenCalledOnce();
      expect(leave).not.toHaveBeenCalled();
      expect(call.mock.calls).toEqual([['POST auth/sign-out']]);
      expect(acknowledge).not.toHaveBeenCalled();
      dismissed.resolve();
      await vi.waitFor(() => expect(acknowledge).toHaveBeenCalledExactlyOnceWith({ id }));
      return;
    }
    if (mode === 'offline') {
      await session.signOut(true, machine);
      expect(call.mock.calls.map(([route]) => route)).toEqual([
        'GET account',
        'POST auth/sign-out',
      ]);
      expect(leave).toHaveBeenCalledExactlyOnceWith({ expected: { machine, person, origin } });
      expect(session.state()).toBe('signed-out');
      expect(await keys.load()).toBeNull();
      expect(await store.load()).toBeUndefined();
      expect(notice).not.toHaveBeenCalled();
      return;
    }
    // The Cloud and local Engine are both unavailable after confirmation.
    // Nothing has been sent, so the person can still cancel this request.
    state
      .mockResolvedValueOnce({ ok: true, value: { state: 'connected', origin, machine, person } })
      .mockResolvedValueOnce({ ok: false, error: 'machine_offline' });
    await session.signOut(true, machine);
    expect(notice).toHaveBeenCalledOnce();
    expect(call.mock.calls).toEqual([['GET account']]);
    expect(session.state()).toBe('signed-in');
    if (mode === 'cancel') await notice.mock.calls[0][0]();
    if (mode === 'plain') await session.signOut();
    if (mode === 'other machine') current = crypto.randomUUID();
    offline = false;
    await vi.waitFor(async () => expect(await store.load()).toBeUndefined(), { timeout: 4000 });
    expect(call.mock.calls.some(([route]) => route === 'DELETE devices/:id')).toBe(
      mode === 'retry',
    );
    expect(session.state()).toBe(mode === 'plain' || mode === 'retry' ? 'signed-out' : 'signed-in');
  } finally {
    session.stop();
    await session.cancel();
    await rm(file, { recursive: true, force: true });
  }
});
