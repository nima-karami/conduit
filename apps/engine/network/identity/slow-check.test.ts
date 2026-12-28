import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeError } from '@conduit/protocol/log-record';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createEngineKeyStore } from './key-store';
import { createNetworkIdentity } from './module';
import { RemovalStorageError } from './removals';

vi.mock('node:child_process', () => ({ execFile: vi.fn(), execFileSync: vi.fn() }));
vi.mock('@conduit/protocol/reconnect', async (original) => ({
  ...(await original<typeof import('@conduit/protocol/reconnect')>()),
  reconnectDelay: () => 1,
}));

const origin = 'http://127.0.0.1:9900';
const timeout = () => Object.assign(new Error('spawnSync'), { status: null, code: 'ETIMEDOUT' });
const refusal = () => Object.assign(new Error('Command failed'), { status: 3 });

/** What PowerShell answers to one check after another; the last answer is for all that follow. */
function checks(...answers: (null | (() => Error))[]) {
  vi.mocked(execFileSync).mockImplementation(() => {
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer) throw answer();
    return Buffer.from('');
  });
}
/** How the wait between two checks finds PowerShell. */
function powershell(run: () => Error | null) {
  vi.mocked(execFile).mockImplementation(((
    _file: string,
    _args: string[],
    _options: object,
    done: (error: Error | null, out: string) => void,
  ) => queueMicrotask(() => done(run(), ''))) as never);
}

beforeEach(() => {
  vi.mocked(execFileSync).mockReset();
  vi.mocked(execFile).mockReset();
  const system = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!system) throw new Error('No platform');
  Object.defineProperty(process, 'platform', { ...system, value: 'win32' });
  vi.stubEnv('SystemRoot', 'C:/Windows');
  onTestFinished(() => {
    Object.defineProperty(process, 'platform', system);
    vi.unstubAllEnvs();
  });
});

function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-slow-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function start(dir = folder()) {
  const failed = vi.fn();
  const identity = createNetworkIdentity({
    failed,
    leaving: async () => {},
    dir,
    origin,
    name: 'machine',
    system: 'win32',
    version: '1',
    form: 'lite',
  });
  onTestFinished(() => identity.close());
  void identity.start();
  const codes = () => failed.mock.calls.map(([, error]) => describeError(error).cause?.code);
  const state = () => identity.handle('network.state', {});
  const prepare = () => identity.handle('network.state', { prepare: true });
  return { dir, identity, codes, state, prepare };
}
const closed = { ok: true, value: { state: 'refused', reason: 'identity_storage' } };

it('brings the network on after a check that ran out of time, without a restart', async () => {
  checks(timeout, null);
  powershell(() => null);
  const e = start();
  expect(await e.state()).toEqual(closed);
  await vi.waitFor(async () =>
    expect(await e.state()).toEqual({ ok: true, value: { state: 'signed_out' } }),
  );
  expect(await e.prepare()).toMatchObject({ ok: true, value: { engine: { system: 'win32' } } });
  expect(e.codes()).toEqual(['STORAGE_CHECK_TIMED_OUT']);
});

it('stays closed while every check runs out of time, and never gives up', async () => {
  checks(timeout);
  powershell(() => null);
  const e = start();
  await vi.waitFor(() => expect(e.codes().length).toBeGreaterThan(3));
  expect(new Set(e.codes())).toEqual(new Set(['STORAGE_CHECK_TIMED_OUT']));
  expect(await e.state()).toEqual(closed);
  expect(await e.identity.handle('network.join', { origin })).toMatchObject({ ok: false });
  expect(e.identity.member()).toBeUndefined();
  expect(readdirSync(e.dir)).toEqual([]);
});

it('does not hold up the engine with another check while PowerShell is still too slow', async () => {
  checks(timeout, null);
  let slow = true;
  powershell(() => (slow ? Object.assign(new Error('killed'), { killed: true }) : null));
  const e = start();
  await vi.waitFor(() => expect(vi.mocked(execFile).mock.calls.length).toBeGreaterThan(3));
  expect(e.identity.member()).toBeUndefined();
  expect(execFileSync).toHaveBeenCalledOnce();
  expect(await e.state()).toEqual(closed);
  slow = false;
  await vi.waitFor(async () =>
    expect(await e.state()).toEqual({ ok: true, value: { state: 'signed_out' } }),
  );
});

it('does not try a refusal again', async () => {
  checks(refusal);
  powershell(() => null);
  expect(() => start()).toThrow(RemovalStorageError);
  expect(execFileSync).toHaveBeenCalledOnce();

  checks(timeout, refusal);
  vi.mocked(execFileSync).mockClear();
  const e = start();
  await vi.waitFor(() => expect(e.codes()).toHaveLength(2));
  expect(e.codes()).toEqual(['STORAGE_CHECK_TIMED_OUT', 'STORAGE_UNSAFE']);
  // Long enough for many more, at a wait of 1 ms.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(execFileSync).toHaveBeenCalledTimes(2);
  expect(await e.state()).toEqual(closed);
});

it('can still sign out while the check runs out of time, and takes nobody in meanwhile', async () => {
  checks(null);
  const dir = folder();
  const keys = createEngineKeyStore(dir);
  await keys.create('engine');
  await keys.adopt(randomUUID());
  checks(timeout);
  powershell(() => Object.assign(new Error('killed'), { killed: true }));
  const e = start(dir);
  expect(await e.state()).toEqual(closed);
  checks(null);
  expect(await e.identity.handle('network.leave', {})).toMatchObject({ ok: true });
  expect(await keys.load()).toBeNull();
  expect(await e.state()).toMatchObject({ value: { state: 'signed_out', removalFailed: true } });
  const certificate = `${randomUUID()}.a.b`;
  expect(await e.identity.handle('network.adopt', { origin, certificate })).toMatchObject({
    ok: false,
  });
  expect(await e.identity.handle('network.join', { origin })).toMatchObject({ ok: false });
});
