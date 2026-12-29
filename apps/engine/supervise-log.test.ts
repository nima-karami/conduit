import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { testTempDir } from '../../test/helpers/temp-roots';
import { runCliWith, spawnServerChild } from './supervise';
import type { SuperviseOptions } from './tray/contracts';

type Exit = { pid?: number; code: number | null; signal: NodeJS.Signals | null };
const next = vi.hoisted(() => ({ exit: undefined as unknown }));

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: (...args: Parameters<typeof real.spawn>) => {
      const exit = next.exit as Exit | undefined;
      if (!exit) return real.spawn(...args);
      const child = Object.assign(new EventEmitter(), { pid: exit.pid });
      queueMicrotask(() => child.emit('close', exit.code, exit.signal));
      return child;
    },
  };
});

async function supervised(exit: Exit) {
  next.exit = exit;
  const userData = testTempDir('supervisor-log-');
  await runCliWith({
    argv: ['--user-data', userData],
    platform: 'linux',
    supervise: async (options: SuperviseOptions) => {
      await options.spawnChild();
      return { reason: 'done' };
    },
  });
  next.exit = undefined;
  const file = path.join(userData, 'supervisor.log');
  return fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
}

const FIXED = ['time', 'severity', 'event', 'message', 'scope', 'service', 'version', 'instance'];

describe('supervisor.log', () => {
  it.each([
    [{ pid: 1, code: 1, signal: null }, 'ERROR', { code: 1 }],
    [{ pid: 1, code: 0, signal: null }, 'INFO', { code: 0 }],
    [{ pid: 1, code: 3, signal: null }, 'INFO', { code: 3 }],
    [{ pid: 1, code: null, signal: 'SIGKILL' as const }, 'ERROR', { signal: 'SIGKILL' }],
  ])('notes a server exit %j and nothing else', async (exit, severity, attributes) => {
    const records = await supervised(exit);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      severity,
      event: 'supervisor.server_exit',
      service: 'conduit-supervisor',
      attributes,
    });
    expect(Object.keys(records[0])).toEqual([...FIXED, 'attributes']);
  });

  it('notes nothing for a server that never started', async () => {
    expect(await supervised({ code: -2, signal: null })).toEqual([]);
  });

  it.each(['SIGHUP', 'SIGTERM'] as const)('notes %s and still ends by it', async (signal) => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const before = process.listenerCount(signal);
    const userData = testTempDir('supervisor-signal-');
    await runCliWith({
      argv: ['--user-data', userData],
      platform: 'linux',
      supervise: async () => {
        expect(process.listenerCount(signal)).toBe(before + 1);
        const [listener] = process.listeners(signal).slice(-1);
        listener(signal);
        expect(process.listenerCount(signal)).toBe(before);
        return { reason: 'done' };
      },
    });
    expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, signal);
    kill.mockRestore();
    const [record, ...rest] = fs
      .readFileSync(path.join(userData, 'supervisor.log'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(record).toMatchObject({
      severity: 'WARN',
      event: 'supervisor.supervisor_signal',
      attributes: { signal },
    });
    expect(rest).toEqual([]);
  });

  it('stops listening once it is done', async () => {
    const before = process.listenerCount('SIGHUP');
    await supervised({ pid: 1, code: 0, signal: null });
    expect(process.listenerCount('SIGHUP')).toBe(before);
  });

  it('is told the code of a server that really crashed', async () => {
    const exits: unknown[] = [];
    const code = await spawnServerChild(
      process.execPath,
      ['-e', 'process.exit(7)'],
      {},
      process.cwd(),
      () => {},
      undefined,
      (...exit) => exits.push(exit),
    );
    expect(code).toBe(7);
    expect(exits).toEqual([[7, null]]);
  });
});
