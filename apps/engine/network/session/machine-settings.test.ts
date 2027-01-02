import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createMachineSettings } from './machine-settings';

const disk = vi.hoisted(() => ({ write: null as null | (() => void) }));
vi.mock('@conduit/workspace/atomic-write', async (original) => {
  const real = await original<typeof import('@conduit/workspace/atomic-write')>();
  return {
    atomicWriteFileSync: (...args: Parameters<typeof real.atomicWriteFileSync>) => {
      disk.write?.();
      real.atomicWriteFileSync(...args);
    },
  };
});

it('only the owner can change machine settings, and only locally can remote access be restored', async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-machine-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'machine.json');
  const owner = randomUUID(),
    who = { via: 'client', person: owner, device: randomUUID() } as const;
  let startup = false;
  const changed = vi.fn();
  const create = () =>
    createMachineSettings({
      file,
      name: 'Tower',
      owner: () => owner,
      changed,
      startsWithComputer: {
        get: async () => startup,
        set: async (on) => {
          startup = on;
        },
      },
    });
  const settings = create();
  expect(settings.agentName()).toBe('Tower');
  expect(await settings.call({ ...who, person: randomUUID() }, 'machine.settings', [])).toEqual({
    ok: false,
    error: 'no_access',
  });
  expect(
    await settings.call({ ...who, via: 'agent', session: 'a' }, 'machine.change', [
      { set: 'name', to: 'bad' },
    ]),
  ).toEqual({ ok: false, error: 'no_access' });
  expect(
    await settings.call(who, 'machine.change', [{ set: 'name', to: ' Office ' }]),
  ).toMatchObject({ ok: true, value: { name: 'Office' } });
  expect(
    await settings.call(who, 'machine.change', [{ set: 'startsWithComputer', to: true }]),
  ).toMatchObject({ ok: true, value: { startsWithComputer: true } });
  expect(
    await settings.call(who, 'machine.change', [{ set: 'remoteAccess', to: false }]),
  ).toMatchObject({ ok: true, value: { remoteAccess: false } });
  expect(await settings.call(who, 'machine.change', [{ set: 'remoteAccess', to: true }])).toEqual({
    ok: false,
    error: 'no_access',
  });
  expect(settings.agentName()).toBe('Office');
  const next = create();
  expect(next.agentName()).toBe('Office');
  expect(next.read()).toEqual({ name: 'Office', remoteAccess: false });
  expect(await next.handle('machine.change', { set: 'remoteAccess', to: true })).toMatchObject({
    ok: true,
    value: { remoteAccess: true },
  });
  expect(await next.handle('machine.settings', { target: randomUUID() })).toEqual({
    ok: false,
    error: 'invalid',
  });
  expect(await next.handle('machine.update', { version: '1' })).toEqual({
    ok: false,
    error: 'machine_needs_update',
  });
  expect(changed).toHaveBeenCalledTimes(3);
  writeFileSync(file, 'invalid');
  expect(create().read().remoteAccess).toBe(false);
});
it('updates only the offered version, once, with no caller-supplied digest or command', async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'engine-update-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const owner = randomUUID(),
    who = { via: 'client', person: owner, device: randomUUID() } as const;
  let offered: string | null = '1.2.3';
  let finish = () => {};
  const install = vi.fn(async (_version: string) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { ok: true, value: undefined } as const;
  });
  const settings = createMachineSettings({
    file: join(dir, 'machine.json'),
    owner: () => owner,
    name: 'Tower',
    startsWithComputer: null,
    changed: vi.fn(),
    update: { offer: () => offered, install, failed: () => ({ version: '1.2.2' }) },
  });
  expect(await settings.call(who, 'machine.settings', [])).toMatchObject({
    value: { update: { version: '1.2.3' }, updateFailed: { version: '1.2.2' } },
  });
  expect(
    await settings.call({ ...who, person: randomUUID() }, 'machine.update', ['1.2.3']),
  ).toEqual({ ok: false, error: 'no_access' });
  expect(
    await settings.handle('machine.update', { version: '1.2.3', sha256: 'a'.repeat(64) }),
  ).toEqual({ ok: false, error: 'invalid' });
  expect(await settings.call(who, 'machine.update', ['0.0.1'])).toEqual({
    ok: false,
    error: 'stale',
  });
  expect(install).not.toHaveBeenCalled();
  const pending = settings.call(who, 'machine.update', ['1.2.3']);
  expect(await settings.handle('machine.update', { version: '1.2.3' })).toEqual({
    ok: true,
    value: { version: '1.2.3', since: expect.any(Number) },
  });
  const during = await settings.handle('machine.settings', {});
  expect(during).toMatchObject({
    value: { updating: { version: '1.2.3', since: expect.any(Number) } },
  });
  expect(during).not.toHaveProperty('value.updateFailed');
  expect(install).toHaveBeenCalledExactlyOnceWith('1.2.3');
  finish();
  expect(await pending).toEqual({ ok: true, value: undefined });
  offered = null;
  expect(await settings.call(who, 'machine.update', ['1.2.3'])).toEqual({
    ok: false,
    error: 'machine_needs_update',
  });
});
it('opens a terminal to set a program up only for the owner, here or from their own client', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-machine-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const owner = randomUUID();
  const who = { via: 'client', person: owner, device: randomUUID() } as const;
  const setUp = vi.fn(async (_request: object, _who: unknown) => ({
    ok: true as const,
    value: { session: 'shell' },
  }));
  const settings = createMachineSettings({
    file: join(dir, 'machine.json'),
    name: 'Tower',
    owner: () => owner,
    changed: vi.fn(),
    startsWithComputer: null,
    setUp,
  });
  const request = { cli: 'claude', step: 'install' };
  const ask = (as: Parameters<typeof settings.call>[0], ...args: unknown[]) =>
    settings.call(as, 'machine.setUp', args);
  const refused = { ok: false, error: 'no_access' };
  expect(await ask({ ...who, person: randomUUID() }, request)).toEqual(refused);
  expect(await ask({ ...who, via: 'agent', session: 'a' }, request)).toEqual(refused);
  expect(await ask(who, { ...request, line: 'rm -rf /' })).toEqual({ ok: false, error: 'invalid' });
  expect(await ask(who, request, request)).toEqual({ ok: false, error: 'invalid' });
  expect(setUp).not.toHaveBeenCalled();
  const opened = { ok: true, value: { session: 'shell' } };
  expect(await ask(who, request)).toEqual(opened);
  expect(await settings.handle('machine.setUp', request)).toEqual(opened);
  expect(setUp).toHaveBeenCalledTimes(2);
  // It waits for a prompt, so it asks again who may see what it types.
  expect(setUp.mock.calls).toEqual([
    [request, who],
    [request, 'local'],
  ]);
});

it('ends remote access before it waits for the disk, and saves it on the next try', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-machine-'));
  onTestFinished(() => {
    disk.write = null;
    rmSync(dir, { recursive: true, force: true });
  });
  const happened: string[] = [];
  const create = () =>
    createMachineSettings({
      file: join(dir, 'machine.json'),
      name: 'Tower',
      owner: () => null,
      changed: () => happened.push('cut'),
      startsWithComputer: null,
    });
  const settings = create();
  const off = () => settings.handle('machine.change', { set: 'remoteAccess', to: false });
  disk.write = () => {
    happened.push('disk');
    throw Error('disk full');
  };
  expect(await off()).toEqual({ ok: false, error: 'conflict' });
  expect(happened).toEqual(['cut', 'disk']);
  expect(settings.read().remoteAccess).toBe(false);
  disk.write = null;
  expect(await off()).toMatchObject({ ok: true });
  expect(create().read().remoteAccess).toBe(false);
});
