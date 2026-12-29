import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createSessionLifecycle } from './lifecycle';

const hosts = vi.hoisted(() => ({ made: 0 }));
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: vi.fn((_file, _args, _options, done) => queueMicrotask(() => done(null, ''))),
  execFileSync: vi.fn(),
}));
vi.mock('@conduit/protocol/reconnect', async (original) => ({
  ...(await original<typeof import('@conduit/protocol/reconnect')>()),
  reconnectDelay: () => 1,
}));
vi.mock('./host', () => ({
  createSessionHost() {
    hosts.made++;
    const on = () => () => {};
    return {
      peer: { onEvent: on, onState: on, state: () => 'connecting' },
      access: { onChanged: on },
      close: async () => {},
    };
  },
}));
type Deps = Parameters<typeof createSessionLifecycle>[0];

/** A signed-in machine on Windows whose first checks fail like this. */
function start(...failures: object[]) {
  const system = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!system) throw new Error('No platform');
  Object.defineProperty(process, 'platform', { ...system, value: 'win32' });
  vi.stubEnv('SystemRoot', 'C:/Windows');
  const dir = mkdtempSync(join(tmpdir(), 'lifecycle-slow-'));
  onTestFinished(() => {
    Object.defineProperty(process, 'platform', system);
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  hosts.made = 0;
  vi.mocked(execFile).mockClear();
  for (const failure of failures)
    vi.mocked(execFileSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('Command failed'), failure);
    });
  const id = randomUUID();
  const connection = {
    keys: { id },
    owner: randomUUID(),
    signal: new AbortController().signal,
    cloud: { call: async () => ({ ok: false, error: 'cloud_unreachable' }) },
  };
  const notOpened = vi.fn();
  const life = createSessionLifecycle({
    dir,
    identity: { connection: () => connection, member: () => id, onChange: () => () => {} },
    projects: () => ({ list: [], complete: true }),
    spacesChanged: () => {},
    agentWork: { deliver: vi.fn() },
    tasksChanged: () => {},
    warn: vi.fn(),
    peopleUnsaved: vi.fn(),
    notOpened,
    notCleared: vi.fn(),
  } as unknown as Deps);
  onTestFinished(() => life.close());
  return () => notOpened.mock.calls.map(([error]) => error?.code);
}

it('opens the sessions after checks that ran out of time', async () => {
  const slow = { status: null, code: 'ETIMEDOUT' };
  const codes = start(slow, slow);
  await vi.waitFor(() => expect(hosts.made).toBe(1));
  expect(codes()).toEqual(['STORAGE_CHECK_TIMED_OUT', 'STORAGE_CHECK_TIMED_OUT']);
});

it('leaves the sessions closed after a refusal', async () => {
  const codes = start({ status: 3 });
  await vi.waitFor(() => expect(codes()).toEqual(['STORAGE_UNSAFE']));
  // Long enough for many more, at a wait of 1 ms.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(execFile).not.toHaveBeenCalled();
  expect(hosts.made).toBe(0);
});
