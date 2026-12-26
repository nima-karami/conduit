import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { NodeHcClient } from '../../packages/workspace/hc-client';
import { instanceNames } from '../../packages/workspace/runtime/instance-names';
import type { AgentDefinition } from '../../packages/workspace/types';
import { testTempDir } from '../../test/helpers/temp-roots';
import { FakeHc } from './hc-client/testing/fake-hc';
import { createServices } from './services';

const cli = (id: string, command: string): AgentDefinition => ({
  id,
  label: id,
  command,
  args: [],
  icon: 'terminal',
  color: 'green',
  cwdStrategy: 'workspaceFolder',
});
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const end of cleanup.splice(0)) await end();
});

function engine() {
  const userData = testTempDir('first-message-');
  const fake = new FakeHc();
  const installed = [cli('cli:claude', 'claude'), cli('cli:other', 'other')];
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
    hc: new NodeHcClient({ connect: () => fake.openClient(), log: () => {} }),
    startCore: async () => {},
    shim: { execPath: process.execPath, shimPath: join(userData, 'shim.cjs') },
    emit: () => {},
    emitTo: async () => true,
    stopping: () => false,
    onHealth: () => {},
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    detectShells: () => [cli('test-shell', 'sh')],
    detectClis: () => [...installed],
    host: { listen: false },
  });
  cleanup.push(async () => {
    await services.close();
    await fake.close();
  });
  const create = async (agentId: string, firstMessage: unknown, more = {}) =>
    services.dispatch(
      {
        id: 1,
        method: 'sessions.create',
        params: { agentId, home: userData, firstMessage, ...more },
      },
      { subscribed: true },
    );
  return {
    services,
    installed,
    userData,
    create,
    sessions: () => services.core.snapshot().sessions,
  };
}

it('holds a first message sent while the engine still reads its mailbox', async () => {
  const e = engine();
  const made = e.create('claude', 'Fix the login page');
  await e.services.core.start();
  expect(await made).toMatchObject({ result: { sessionId: expect.any(String) } });
  expect(await made).not.toHaveProperty('result.messageError');
  const { threads } = e.services.core.snapshot().mcp;
  expect(threads.map((t) => t.participants)).toEqual([expect.arrayContaining(['claude-1'])]);
});

it('refuses what the agent could never read, and opens nothing', async () => {
  const e = engine();
  await e.services.core.start();
  for (const agent of ['cli:other', 'test-shell'])
    expect(await e.create(agent, 'Fix it')).toHaveProperty('error.message', 'messaging-off');
  for (const body of ['', 'x'.repeat(16_001), 7])
    expect(await e.create('claude', body)).toHaveProperty('error.message', 'message-invalid');
  await e.services.dispatch(
    { id: 2, method: 'serverSettings.patch', params: { patch: { conduitMcp: false } } },
    { subscribed: true },
  );
  expect(await e.create('claude', 'Fix it')).toHaveProperty('error.message', 'messaging-off');
  expect(e.sessions()).toEqual([]);
});

it('remembers a folder for the person who starts an agent in it, not for an agent that does', async () => {
  const e = engine();
  await e.services.core.start();
  const file = join(e.userData, 'recent-folders.json');
  const opener = { handle: 'claude-9', sessionId: 'lead' };
  expect(await e.create('claude', undefined, { openedBy: opener })).toHaveProperty('result');
  expect(existsSync(file)).toBe(false);
  expect(await e.create('claude', undefined)).toHaveProperty('result');
  expect(Object.values(JSON.parse(readFileSync(file, 'utf8')))).toEqual([[e.userData]]);
});

it('starts the agent with its message when the recent folders cannot be kept', async () => {
  const e = engine();
  mkdirSync(join(e.userData, 'recent-folders.json'));
  await e.services.core.start();
  const made = await e.create('claude', 'Fix the login page');
  expect(made).toMatchObject({ result: { sessionId: expect.any(String) } });
  expect(made).not.toHaveProperty('result.messageError');
  expect(e.services.core.snapshot().mcp.threads).toHaveLength(1);
});

it('starts an agent that was installed after the engine looked for agents', async () => {
  const e = engine();
  await e.services.core.start();
  e.installed.push(cli('cli:codex', 'codex'));
  expect(await e.create('codex', undefined)).toMatchObject({
    result: { sessionId: expect.any(String) },
  });
  expect(await e.create('never-installed', undefined)).toHaveProperty(
    'error.message',
    'unknown-agent',
  );
});
