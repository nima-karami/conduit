import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { login } from './login';
import { logout } from './logout';
import { status } from './status';
import { switchEngine } from './switch';

it('prints the removal warning before acknowledging it', async () => {
  const id = randomUUID();
  const write = vi.fn();
  const api = {
    state: vi
      .fn()
      .mockResolvedValue({ state: 'signed_out', removalFailed: true, removalWarning: id }),
    join: vi.fn(),
    leave: vi.fn(),
    acknowledgeRemovalWarning: vi.fn(async () => {
      expect(write).toHaveBeenCalledWith(expect.stringContaining('may stay listed'));
    }),
  };
  await status(api, write);
  expect(api.acknowledgeRemovalWarning).toHaveBeenCalledExactlyOnceWith(id);
});

it('prints the code, polls until connected and leaves local sessions alone', async () => {
  const write = vi.fn();
  const connected = {
    state: 'connected',
    machine: 'work',
    person: 'a',
    origin: 'https://example.org',
  };
  const api = {
    state: vi.fn().mockResolvedValueOnce({ state: 'signed_out' }).mockResolvedValue(connected),
    join: vi.fn().mockResolvedValue({
      code: 'ABCD-EFGH',
      verifyUrl: 'https://example.org/join/ABCD-EFGH',
      expiresAt: Date.now() + 600000,
    }),
    leave: vi.fn(),
  };
  await login(api, 'https://example.org', write, async () => {});
  expect(write.mock.calls.flat().join(' ')).toContain('ABCD-EFGH');
  await status(api, write);
  expect(write).toHaveBeenLastCalledWith(expect.stringContaining('Connected'));
  await logout(api, write);
  expect(api.leave).toHaveBeenCalledOnce();
});
it('a second run takes over the running engine and its sessions', async () => {
  const ensure = vi.fn().mockResolvedValue(undefined);
  const activate = vi.fn();
  await switchEngine(ensure, activate, vi.fn());
  expect(ensure).toHaveBeenCalledOnce();
  expect(activate).toHaveBeenCalledOnce();
  expect(ensure.mock.invocationCallOrder[0]).toBeLessThan(activate.mock.invocationCallOrder[0]);
});
it('a stop during the switch leaves the old engine working', async () => {
  const restore = vi.fn();
  const activate = vi.fn();
  await expect(
    switchEngine(
      async () => {
        throw Error('interrupted');
      },
      activate,
      restore,
    ),
  ).rejects.toThrow('interrupted');
  expect(restore).toHaveBeenCalledOnce();
  expect(activate).not.toHaveBeenCalled();
});
it('keeps a pending code and reports expiry without joining a second time', async () => {
  const state = {
    state: 'waiting',
    code: 'ABCD-EFGH',
    verifyUrl: 'https://cloud.test/join',
    expiresAt: Date.now() + 60000,
  };
  const api = {
    state: vi.fn().mockResolvedValueOnce(state).mockResolvedValue({ state: 'expired' }),
    join: vi.fn(),
    leave: vi.fn(),
  };
  await expect(login(api, 'https://cloud.test', vi.fn(), async () => {})).rejects.toThrow(
    'expired',
  );
  expect(api.join).not.toHaveBeenCalled();
});
it('does not replace a launcher if interrupted while waiting for the engine', async () => {
  const stop = new AbortController();
  const restore = vi.fn();
  const activate = vi.fn();
  await expect(
    switchEngine(
      async () => {
        stop.abort();
      },
      activate,
      restore,
      stop.signal,
    ),
  ).rejects.toThrow();
  expect(restore).toHaveBeenCalledOnce();
  expect(activate).not.toHaveBeenCalled();
});

it('reports pending removal at logout and on later status checks', async () => {
  const api = {
    state: vi.fn().mockResolvedValue({ state: 'signed_out', removalPending: true }),
    leave: vi.fn(),
    join: vi.fn(),
  };
  const write = vi.fn();
  await logout(api, write);
  expect(write).toHaveBeenCalledWith(expect.stringContaining('when Conduit reconnects'));
  await status(api, write);
  expect(write).toHaveBeenLastCalledWith(expect.stringContaining('pending'));
});

it('warns on logout and status when Cloud removal cannot be queued', async () => {
  const api = {
    state: vi.fn().mockResolvedValue({ state: 'signed_out', removalFailed: true }),
    leave: vi.fn(),
    join: vi.fn(),
  };
  const write = vi.fn();
  await logout(api, write);
  await status(api, write);
  expect(write.mock.calls).toEqual([
    [expect.stringContaining('may stay listed')],
    [expect.stringContaining('may stay listed')],
  ]);
});
