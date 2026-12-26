import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { NodeHcClient } from '../../packages/workspace/hc-client';
import { instanceNames } from '../../packages/workspace/runtime/instance-names';
import { testTempDir } from '../../test/helpers/temp-roots';
import { FakeHc } from './hc-client/testing/fake-hc';
import { createLibraryRoleResolver, createServices } from './services';

it('stores per-role collections through the Library RPC', async () => {
  const userData = testTempDir('library-wiring-');
  const fake = new FakeHc();
  const hc = new NodeHcClient({ connect: () => fake.openClient(), log: () => {} });
  const services = createServices({
    userData,
    names: instanceNames(userData, process.platform === 'win32' ? 'win32' : 'posix', tmpdir(), {
      home: userData,
      uid: 1000,
      runtimeDir: '',
    }),
    serverDir: userData,
    platform: process.platform,
    e2e: true,
    appVersion: '9.9.9',
    logPath: join(userData, 'server.log'),
    env: {},
    homeDir: userData,
    hc,
    startCore: async () => {},
    shim: { execPath: process.execPath, shimPath: join(userData, 'shim.cjs') },
    emit: () => {},
    emitTo: async () => true,
    stopping: () => false,
    onHealth: () => {},
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    detectShells: () => [
      {
        id: 'test-shell',
        label: 'Shell',
        command: 'sh',
        args: [],
        icon: 'terminal',
        color: 'green',
        cwdStrategy: 'workspaceFolder',
      },
    ],
    detectClis: () => [],
    host: { listen: false },
  });
  const dispatch = (method: string, params: unknown) =>
    services.dispatch({ id: 1, method, params }, { subscribed: true });
  try {
    const collection = { id: 'c-12345678', name: 'Runbooks', sources: [] };
    const next = { rev: 0, collections: [collection], roleCollections: { lead: [collection.id] } };
    expect(await dispatch('library.save', { next })).toEqual({ result: { ok: true, rev: 1 } });
    expect(await dispatch('library.get', {})).toEqual({
      result: { config: { ...next, rev: 1 }, sources: {} },
    });
  } finally {
    await services.close();
    await fake.close();
  }
});

it('resolves Library roles lazily, for callers on this machine only', () => {
  const libraryRoleOf = vi.fn(() => 'lead' as const);
  let mcp: { libraryRoleOf: typeof libraryRoleOf } | undefined;
  const roleOf = createLibraryRoleResolver(() => mcp);
  const caller = { machine: 'local', handle: 'worker-1', sessionId: 's1' };

  expect(roleOf(caller)).toBeNull();
  mcp = { libraryRoleOf };
  expect(roleOf(caller)).toBe('lead');
  expect(libraryRoleOf).toHaveBeenLastCalledWith(caller.sessionId);

  libraryRoleOf.mockClear();
  expect(roleOf({ ...caller, machine: 'm-0123abcd' })).toBeNull();
  expect(libraryRoleOf).not.toHaveBeenCalled();
});
