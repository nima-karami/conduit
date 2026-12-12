import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { createServices } from '../../server/services';
import { NodeHcClient } from '../../src/hc-client';
import { FakeHc } from '../../src/hc-client/testing/fake-hc';
import { instanceNames } from '../../src/instance-names';
import { testTempDir } from '../helpers/temp-roots';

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
    secret: () => 'library-wiring-fixture',
    selfRuntime: {
      local: { version: '9.9.9', linkMajor: 1, platform: 'linux', arch: 'x64' },
      runtime: { nodeExe: null, serverDir: userData, hcExe: userData, shimFile: userData },
    },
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
    emitTo: () => {},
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
