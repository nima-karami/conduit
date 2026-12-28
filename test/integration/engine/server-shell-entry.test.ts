import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptySnapshot } from '../../../apps/engine/compose';
import type { ShellCore } from '../../../apps/engine/lifecycle/shell';
import { runServer } from '../../../apps/engine/main';
import { SERVER_SECRET_FILE } from '../../../packages/workspace/runtime/server-secret';

const directories: string[] = [];
const closes: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closes.splice(0)) await close();
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function profile() {
  const dir = await mkdtemp(path.join(tmpdir(), 'w3-test-entry-'));
  directories.push(dir);
  return dir;
}
function core(): ShellCore {
  return {
    start: vi.fn<ShellCore['start']>(() => new Promise(() => {})),
    beginStopping: vi.fn(async () => {}),
    killSessions: vi.fn(async () => 0),
    persist: vi.fn(async () => {}),
    snapshot: emptySnapshot,
    idleState: vi.fn(async () => ({ liveTerminals: 0, pendingTimers: false, busyTokens: false })),
  };
}

describe('server entry wiring', () => {
  it('binds the lock before invoking startup and exits a second instance with zero', async () => {
    const dir = await profile();
    const firstCore = core();
    const first = await runServer(['--user-data', dir], { core: firstCore });
    expect(first.transport).toBeDefined();
    if (!first.transport) throw new Error('missing transport');
    closes.push(() => first.close?.() ?? Promise.resolve());
    const secondCore = core();
    const second = await runServer(['--user-data', dir], { core: secondCore });
    expect(second.code).toBe(0);
    expect(secondCore.start).not.toHaveBeenCalled();
    expect(firstCore.start).toHaveBeenCalledTimes(1);
  });

  it('a second start that loses the bind leaves the live server able to stop', async () => {
    const dir = await profile();
    const exit = vi.fn();
    const server = await runServer(['--user-data', dir], { core: core(), exit });
    expect(server.transport).toBeDefined();
    closes.push(() => server.close?.() ?? Promise.resolve());
    expect((await runServer(['--user-data', dir], { core: core() })).code).toBe(0);
    const directFallback = vi.fn(async () => 10);
    const stopped = await runServer(['--user-data', dir, '--stop-all'], { directFallback });
    expect(stopped.code).toBe(0);
    expect(directFallback).not.toHaveBeenCalled();
  });

  it('routes --stop-all through the live server without using the direct fallback', async () => {
    const dir = await profile();
    const x = core();
    vi.mocked(x.killSessions).mockResolvedValue(5);
    const exit = vi.fn();
    const server = await runServer(['--user-data', dir], { core: x, exit });
    expect(server.transport).toBeDefined();
    closes.push(() => server.close?.() ?? Promise.resolve());
    const directFallback = vi.fn(async () => 10);
    const stopped = await runServer(['--user-data', dir, '--stop-all'], { directFallback });
    expect(stopped.code).toBe(0);
    expect(directFallback).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(3));
  });

  it('ends the real process with process.exit once the reply is flushed and the pipe closed', async () => {
    const dir = await profile();
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    try {
      const server = await runServer(['--user-data', dir], { core: core() });
      closes.push(() => server.close?.() ?? Promise.resolve());
      const stopped = await runServer(['--user-data', dir, '--stop-all'], {
        directFallback: vi.fn(async () => 0),
      });
      expect(stopped).toEqual({ code: 0 });
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(3));
    } finally {
      exit.mockRestore();
    }
  });

  it('gives up its pipe and says why when its start fails, so the next start can succeed', async () => {
    const dir = await profile();
    // Nothing can be moved over a folder that holds something, on every system.
    const secret = path.join(dir, SERVER_SECRET_FILE);
    await mkdir(secret);
    await writeFile(path.join(secret, 'x'), '');
    await expect(runServer(['--user-data', dir], { core: core() })).rejects.toThrow();
    const log = await readFile(path.join(dir, 'server.log'), 'utf8');
    expect(JSON.parse(log.trim())).toMatchObject({
      severity: 'ERROR',
      event: 'server.start_failed',
      error: { type: 'Error', code: expect.stringMatching(/^E[A-Z]+$/) },
    });
    // An error's text can hold a path.
    expect(log).not.toContain(dir);

    await rm(secret, { recursive: true });
    const next = await runServer(['--user-data', dir], { core: core() });
    closes.push(() => next.close?.() ?? Promise.resolve());
    expect(next.transport).toBeDefined();
  });

  it('goes on while its log cannot be written, says so once, and logs again when it can', async () => {
    const dir = await profile();
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { transport, close } = await runServer(['--user-data', dir], { core: core() });
      if (!transport) throw new Error('missing transport');
      closes.push(() => close?.() ?? Promise.resolve());
      // Fails like a full disk does, on every system.
      const log = path.join(dir, 'server.log');
      await rm(log);
      await mkdir(log);
      transport.onError(new Error('one'));
      transport.onError(new Error('two'));
      expect(said).toHaveBeenCalledTimes(1);
      await rm(log, { recursive: true });
      // The log waits a minute before it tries again.
      vi.setSystemTime(Date.now() + 61_000);
      transport.onError(new TypeError('three'));
      const records = (await readFile(log, 'utf8'))
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(records[0]).toMatchObject({ event: 'log.lines_lost' });
      expect(records.at(-1)).toMatchObject({ error: { type: 'TypeError' } });
    } finally {
      vi.useRealTimers();
      said.mockRestore();
    }
  });

  it('rejects launches without the explicit profile required for instance isolation', async () => {
    await expect(runServer([])).rejects.toThrow('--user-data');
  });
});
