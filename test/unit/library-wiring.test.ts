import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { disposeHarnesses, harness } from '../../server/domain/testing/fakes';

import { createServices } from '../../server/services';
import { NodeHcClient } from '../../src/hc-client';
import { FakeHc } from '../../src/hc-client/testing/fake-hc';
import { instanceNames } from '../../src/instance-names';
import { testTempDir } from '../helpers/temp-roots';

afterEach(disposeHarnesses);

it('applies an assignment before the child spawns', async () => {
  const h = harness();
  const beforeStart = vi.fn(async () => {
    expect(h.runtime.spawns).toHaveLength(0);
  });
  const request = {
    callerSessionId: null,
    openedBy: { handle: 'lead', sessionId: 'lead-session' },
    home: h.home,
    label: undefined,
    focus: false,
    launch: { kind: 'agent', agentId: 'sh' } as const,
    closeWhenDone: false,
    beforeStart,
  };
  const result = await h.domain.domain.openSession(request);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  expect(beforeStart).toHaveBeenCalledWith(result.sessionId);
  expect(h.runtime.spawns).toHaveLength(1);
});

it('logs a failed assignment callback and still starts the created child', async () => {
  const h = harness();
  const beforeStart = vi.fn(async () => {
    throw new Error('Library link disconnected');
  });
  const result = await h.domain.domain.openSession({
    callerSessionId: null,
    openedBy: { handle: 'lead', sessionId: 'lead-session' },
    home: h.home,
    label: undefined,
    focus: false,
    launch: { kind: 'agent', agentId: 'sh' },
    closeWhenDone: false,
    beforeStart,
  });
  expect(result.ok).toBe(true);
  expect(h.logs).toContain('warn session MCP open pre-start callback failed');
  expect(h.runtime.spawns).toHaveLength(1);
});

it('rejects owner assignments to missing local sessions', async () => {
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
  const assign = (sessionId: string) =>
    dispatch('library.assign', { machine: 'local', sessionId, collections: [] });
  try {
    expect(await assign('missing-session')).toMatchObject({
      result: { ok: false, error: { code: 'not_found' } },
    });
    const created = await dispatch('sessions.create', { agentId: 'test-shell', home: userData });
    expect(created).toMatchObject({ result: { sessionId: expect.any(String) } });
    const [session] = services.domain.sessions.list();
    expect(session).toBeDefined();
    if (!session) throw new Error('Expected a local session');
    expect(await assign(session.id)).toMatchObject({ result: { ok: true } });
  } finally {
    await services.close();
    await fake.close();
  }
});
