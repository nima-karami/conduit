import type { DesktopEvent, DesktopStatus } from '@conduit/workspace/contracts/desktop-network';
import { expect, it, vi } from 'vitest';
import { createDesktopHost } from './desktop-host';

it('publishes the origin, installs on connection and removes the store on sign-out', async () => {
  const events = new Set<(event: DesktopEvent) => void>();
  const status: DesktopStatus = {
    origin: 'https://test.example.org',
    machine: null,
    state: 'signed-out',
    connection: 'offline',
    failure: null,
    registered: true,
  };
  const invoke = vi.fn().mockResolvedValue({ ok: true, value: status });
  const uninstall = vi.fn();
  const install = vi.fn(() => uninstall);
  const host = createDesktopHost(
    {
      invoke,
      subscribe(cb) {
        events.add(cb);
        return () => events.delete(cb);
      },
    },
    { closeViews: vi.fn() },
    install,
  );
  await host.ready;
  expect(host.network.origin).toBe(status.origin);
  for (const cb of [...events])
    cb({ t: 'status', status: { ...status, state: 'signed-in', connection: 'connecting' } });
  expect(install).toHaveBeenCalledOnce();
  for (const cb of [...events]) cb({ t: 'status', status });
  expect(uninstall).toHaveBeenCalledOnce();
  expect(host.network.status()).toBe('signed-out');
  host.close();
  expect(events.size).toBe(0);
});

it('passes the choice from the sign-out dialog unchanged', async () => {
  const invoke = vi.fn(async () => ({ ok: false, error: 'signed_out' }) as const);
  const host = createDesktopHost(
    { invoke, subscribe: () => vi.fn() },
    { closeViews: vi.fn() },
    () => vi.fn(),
  );
  await host.ready;
  for (const removeComputer of [false, true]) {
    await host.signOut(removeComputer);
    expect(invoke).toHaveBeenLastCalledWith({ op: 'signOut', removeComputer });
  }
  host.close();
});

it('asks main for the partition of an agent’s localhost', async () => {
  const invoke = vi.fn(async () => ({ ok: true, value: { partition: 'p' } }) as const);
  const host = createDesktopHost(
    { invoke, subscribe: () => vi.fn() },
    { closeViews: vi.fn() },
    () => vi.fn(),
  );
  await host.ready;
  expect(await host.localhost('m', 's')).toEqual({ ok: true, value: { partition: 'p' } });
  expect(invoke).toHaveBeenLastCalledWith({ op: 'localhost', to: 'm', session: 's' });
  host.close();
});
