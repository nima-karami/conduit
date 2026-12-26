import { type ChildProcess, execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runGitBin } from '@conduit/git/git-exec';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FolderRequest } from './folder-process';
import { createFolderRunner, type FolderRunner } from './folder-runner';

let dir: string;
let entry: string;
let runner: FolderRunner;
const open: FolderRunner[] = [];
const start = (script = entry, limit?: number) => {
  runner = createFolderRunner({ entry: script, limit });
  open.push(runner);
  return runner;
};
const list = (at: string | null): FolderRequest => ({
  op: 'list',
  path: at,
  hidden: false,
  profile: path.join(dir, 'private'),
  files: 'owner',
  roots: null,
});
const script = (name: string, body: string) => {
  const file = path.join(dir, `${name}.cjs`);
  fs.writeFileSync(file, body);
  return file;
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'conduit-folders-')));
  entry = path.join(dir, 'folder-process.js');
  await build({
    entryPoints: ['apps/engine/workbench/folders/folder-process.ts'],
    outfile: entry,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'error',
  });
});
afterEach(() => {
  for (const r of open.splice(0)) r.close();
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the real process', () => {
  it('blocks the actual profile in the child without blocking its neighbours', async () => {
    const profile = path.join(dir, 'private'),
      shared = path.join(dir, 'shared');
    fs.mkdirSync(profile);
    fs.mkdirSync(shared);
    const worker = start(),
      options = { person: 'ana', timeoutMs: 10000 };
    expect(await worker.run({ ...list(profile), files: 'filtered' }, options)).toEqual({
      ok: false,
      error: 'blocked',
    });
    expect(await worker.run({ ...list(shared), files: 'filtered' }, options)).toMatchObject({
      ok: true,
    });
  });
  it('tells another person nothing about a private folder, and its owner everything', async () => {
    const profile = path.join(dir, 'private-details');
    fs.mkdirSync(path.join(profile, 'repo'), { recursive: true });
    const repo = path.join(profile, 'repo');
    expect((await runGitBin('git', ['init', '-b', 'secret'], { cwd: repo })).ok).toBe(true);
    const o = { person: 'ana', timeoutMs: 10_000 };
    const ask = (files: 'owner' | 'filtered') => ({ paths: [repo], profile, files });
    const details = { op: 'details', running: [[repo]] } as const;
    start();
    expect(await runner.run({ ...details, ...ask('filtered') }, o)).toEqual({
      ok: true,
      value: [{ path: repo, access: 'blocked', branch: null, agents: 0 }],
    });
    expect(await runner.run({ ...details, ...ask('owner') }, o)).toEqual({
      ok: true,
      value: [{ path: repo, access: 'ok', branch: 'secret', agents: 1 }],
    });
    expect(await runner.run({ op: 'usable', ...ask('filtered') }, o)).toEqual({
      ok: true,
      value: [],
    });
    expect(await runner.run({ op: 'usable', ...ask('owner') }, o)).toEqual({
      ok: true,
      value: [repo],
    });
  });

  // Windows has no chmod that shuts a folder, and root opens it anyway.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'says in the details that a folder without permission is shut',
    async () => {
      const locked = path.join(dir, 'no-permission');
      fs.mkdirSync(locked, { mode: 0 });
      const reply = await start().run(
        {
          op: 'details',
          paths: [locked],
          running: [],
          profile: path.join(dir, 'private'),
          files: 'owner',
        },
        { person: 'ana', timeoutMs: 10_000 },
      );
      fs.chmodSync(locked, 0o700);
      expect(reply).toMatchObject({ value: [{ access: 'denied' }] });
    },
  );

  it('lists, searches, makes and checks folders on this disk', async () => {
    const work = path.join(dir, 'work');
    fs.mkdirSync(path.join(work, 'inner', 'my site'), { recursive: true });
    fs.writeFileSync(path.join(work, 'file.txt'), '');
    start();
    const o = { person: 'ana', timeoutMs: 10_000 };
    expect(await runner.run(list(work), o)).toMatchObject({
      ok: true,
      value: {
        path: work,
        entries: [{ name: 'inner', path: path.join(work, 'inner'), access: 'ok' }],
      },
    });
    expect(await runner.run(list(path.join(work, 'file.txt')), o)).toEqual({
      ok: false,
      error: 'not-a-folder',
    });
    expect(
      await runner.run(
        {
          op: 'search',
          under: work,
          text: 'SITE',
          hidden: false,
          profile: path.join(dir, 'private'),
          files: 'owner',
        },
        o,
      ),
    ).toMatchObject({ value: { matches: [{ name: 'my site' }] } });
    const make: FolderRequest = {
      op: 'create',
      parent: work,
      name: 'new',
      profile: path.join(dir, 'private'),
      files: 'owner',
    };
    expect(await runner.run(make, o)).toMatchObject({ value: { name: 'new' } });
    expect(await runner.run(make, o)).toEqual({ ok: false, error: 'exists' });
    expect(
      await runner.run(
        {
          op: 'usable',
          paths: [work, path.join(work, 'gone')],
          profile: path.join(dir, 'private'),
          files: 'owner',
        },
        o,
      ),
    ).toEqual({ ok: true, value: [work] });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'finds a folder without permissions denied, though it passes stat',
    async () => {
      const shut = path.join(dir, 'perm', 'shut');
      fs.mkdirSync(shut, { recursive: true });
      fs.chmodSync(shut, 0);
      const reply = await start().run(list(path.dirname(shut)), {
        person: 'ana',
        timeoutMs: 10_000,
      });
      fs.chmodSync(shut, 0o700);
      expect(reply).toMatchObject({ value: { entries: [{ name: 'shut', access: 'denied' }] } });
    },
  );

  it('names the branch of a repository, and counts the agents in a folder, also those that came through a link', async () => {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    expect((await runGitBin('git', ['init', '-b', 'feature/x'], { cwd: repo })).ok).toBe(true);
    const paths = [repo, path.join(repo, 'src'), path.join(dir, 'gone')];
    const link = path.join(dir, 'link');
    fs.symlinkSync(repo, link, 'junction');
    // One agent holds the folder twice, one through a link, and one is somewhere that has gone.
    const running = [[repo, link], [link], [paths[2]], []];
    const reply = await start().run(
      { op: 'details', paths, running, profile: path.join(dir, 'private'), files: 'owner' },
      { person: 'ana', timeoutMs: 10_000 },
    );
    expect(reply).toEqual({
      ok: true,
      value: [
        { path: paths[0], access: 'ok', branch: 'feature/x', agents: 2 },
        { path: paths[1], access: 'ok', branch: null, agents: 0 },
        { path: paths[2], access: 'ok', branch: null, agents: 0 },
      ],
    });
  });
});

describe('a process that does not answer', () => {
  it.skipIf(process.platform === 'win32')("four dead mounts don't delay a file read", async () => {
    const fifos = [1, 2, 3, 4].map((n) => path.join(dir, `dead-${n}`));
    execFileSync('mkfifo', fifos);
    // Opening a pipe nobody writes to holds a file thread for good, as a dead mount does.
    const dead = script(
      'dead',
      `for (const f of ${JSON.stringify(fifos)}) require('fs').open(f, 'r', () => {});
         process.on('message', () => {});`,
    );
    const listing = start(dead).run(list('/dead'), { person: 'ana', timeoutMs: 1500 });
    const started = performance.now();
    await fs.promises.readFile(entry);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(await listing).toBe('timeout');
  });

  const pidScript = () =>
    script(
      'silent',
      `require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'pids'))}, process.pid + '\\n');
       process.on('message', () => {});`,
    );
  // The file is there before the number is: an unfinished line is no process yet.
  const pids = () =>
    fs.existsSync(path.join(dir, 'pids'))
      ? fs.readFileSync(path.join(dir, 'pids'), 'utf8').split('\n').slice(0, -1).map(Number)
      : [];

  it('is over at once when cancelled, without waiting for the process', async () => {
    fs.rmSync(path.join(dir, 'pids'), { force: true });
    const cancel = new AbortController();
    const running = start(pidScript()).run(list('/'), {
      person: 'ana',
      timeoutMs: 60_000,
      signal: cancel.signal,
    });
    await vi.waitFor(() => expect(pids()).toHaveLength(1), { timeout: 10_000 });
    cancel.abort();
    // A turn of the event loop and not a time: a busy machine can hold any test up for 50 ms.
    const nextTurn = new Promise((resolve) => setImmediate(resolve, 'still waiting'));
    expect(await Promise.race([running, nextTurn])).toBe('cancelled');
    await vi.waitFor(() => expect(alive(pids()[0])).toBe(false), { timeout: 5000 });
  });

  it('waits its turn, and a cancelled one never starts', async () => {
    fs.rmSync(path.join(dir, 'pids'), { force: true });
    const cancel = new AbortController();
    start(pidScript(), 1);
    const first = runner.run(list('/'), { person: 'ana', timeoutMs: 60_000 });
    const second = runner.run(list('/'), {
      person: 'ana',
      timeoutMs: 60_000,
      signal: cancel.signal,
    });
    await vi.waitFor(() => expect(pids()).toHaveLength(1), { timeout: 10_000 });
    cancel.abort();
    expect(await second).toBe('cancelled');
    runner.close();
    expect(await first).toBe('cancelled');
    expect(pids()).toHaveLength(1);
  });

  it('rejects when the process dies, and the next request gets a new one', async () => {
    const flag = path.join(dir, 'died');
    const dies = script(
      'dies',
      `const fs = require('fs');
       process.on('message', () => {
         if (!fs.existsSync(${JSON.stringify(flag)})) { fs.writeFileSync(${JSON.stringify(flag)}, ''); process.exit(3); }
         process.send({ reply: { ok: true, value: process.pid }, stuck: false });
       });`,
    );
    start(dies);
    await expect(runner.run(list('/'), { person: 'ana', timeoutMs: 10_000 })).rejects.toThrow(
      'ended',
    );
    expect(await runner.run(list('/'), { person: 'ana', timeoutMs: 10_000 })).toMatchObject({
      ok: true,
    });
  });

  it('counts against the limit until it has really ended', async () => {
    const children: EventEmitter[] = [];
    runner = createFolderRunner({
      entry: '',
      limit: 1,
      spawn: () => {
        const child = Object.assign(new EventEmitter(), { kill: () => true, send: () => true });
        children.push(child);
        return child as unknown as ChildProcess;
      },
    });
    open.push(runner);
    const cancel = new AbortController();
    const first = runner.run(list('/'), {
      person: 'ana',
      timeoutMs: 60_000,
      signal: cancel.signal,
    });
    cancel.abort();
    expect(await first).toBe('cancelled');
    const second = runner.run(list('/'), { person: 'ana', timeoutMs: 60_000 });
    expect(children).toHaveLength(1);
    children[0].emit('exit');
    expect(children).toHaveLength(2);
    children[1].emit('message', { reply: { ok: false, error: 'timeout' }, stuck: true });
    expect(await second).toEqual({ ok: false, error: 'timeout' });
  });

  it('gives one person two places at most, so a dead drive of theirs keeps nobody else waiting', async () => {
    const children: EventEmitter[] = [];
    const sent: string[] = [];
    runner = createFolderRunner({
      entry: '',
      limit: 4,
      spawn: () => {
        const child = Object.assign(new EventEmitter(), {
          kill: () => true,
          send: (q: FolderRequest) => sent.push('path' in q ? String(q.path) : ''),
        });
        children.push(child);
        return child as unknown as ChildProcess;
      },
    });
    open.push(runner);
    const ask = (person: string, at: string) =>
      runner.run(list(at), { person, timeoutMs: 60_000 }).catch(() => 'ended');
    const asked = ['/1', '/2', '/3'].map((at) => ask('ana', at));
    asked.push(ask('ben', '/ben'));
    expect(sent).toEqual(['/1', '/2', '/ben']);
    children[0].emit('message', { reply: { ok: false, error: 'timeout' }, stuck: true });
    expect(await asked[0]).toEqual({ ok: false, error: 'timeout' });
    expect(sent).toHaveLength(3);
    children[0].emit('exit');
    expect(sent).toEqual(['/1', '/2', '/ben', '/3']);
    // A process that rests after its answer is nobody's place.
    children[1].emit('message', { reply: { ok: true, value: null }, stuck: false });
    expect(await asked[1]).toMatchObject({ ok: true });
    void ask('ana', '/4');
    expect(sent.at(-1)).toBe('/4');
  });

  it('is reused when it is healthy and replaced when a call is stuck in it', async () => {
    const counts = script(
      'counts',
      `let n = 0;
       process.on('message', (m) => process.send({ reply: { ok: true, value: process.pid }, stuck: ++n === 2 }));`,
    );
    start(counts);
    const pid = async () => {
      const reply = await runner.run(list('/'), { person: 'ana', timeoutMs: 10_000 });
      return typeof reply === 'object' && reply.ok ? reply.value : reply;
    };
    const [a, b, c] = [await pid(), await pid(), await pid()];
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });
});
