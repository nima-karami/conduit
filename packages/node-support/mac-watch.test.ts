import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DirWatch, watchDir } from './watch-dir';

vi.mock('node:worker_threads', { spy: true });
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return { ...real, watch: vi.fn(real.watch) };
});

// A process of its own, so that it writes also while this one is busy with its watches.
const WRITER = `
const fs = require('node:fs');
const [dir, count] = process.argv.slice(1);
const cell = new Int32Array(new SharedArrayBuffer(4));
console.log('started');
for (let i = 0; i < Number(count); i++) {
  fs.writeFileSync(dir + '/f' + i, 'x');
  Atomics.wait(cell, 0, 0, 1);
}
`;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe.skipIf(process.platform !== 'darwin')('watchDir on a Mac', () => {
  let base: string;
  let open: DirWatch[];
  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mac-watch-')));
    open = [];
  });
  afterEach(() => {
    for (const watch of open) watch.close();
    fs.rmSync(base, { recursive: true, force: true });
  });
  const folder = (name: string) => {
    const dir = path.join(base, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  function watch(dir: string, recursive = true) {
    const seen = new Set<string | null>();
    const ready = vi.fn();
    const gone = vi.fn();
    const handle = watchDir(dir, { recursive, onReady: ready }, (_, name) => seen.add(name), gone);
    open.push(handle);
    return { handle, seen, ready, gone };
  }

  it('loses no change while other watches start and stop', async () => {
    const all = Array.from({ length: 400 }, (_, i) => `f${i}`);
    const dir = folder('watched');
    const { seen } = watch(dir);
    await wait(500);
    const writer = spawn(process.execPath, ['-e', WRITER, dir, String(all.length)]);
    const ended = new Promise((done) => writer.on('close', done));
    await new Promise((done) => writer.stdout.once('data', done));
    let writing = true;
    void ended.then(() => {
      writing = false;
    });
    for (let i = 0; writing; i++) {
      const other = watch(folder(`other-${i}`));
      await wait(40);
      if (i % 2) other.handle.close();
      await wait(40);
    }
    await vi.waitFor(() => expect(all.filter((name) => !seen.has(name))).toEqual([]), {
      timeout: 5000,
    });
  }, 30_000);

  it('tells of each change from the moment it is asked for, or that one was missed', async () => {
    for (let round = 0; round < 10; round++) {
      const dir = folder(`new-${round}`);
      const { seen, ready } = watch(dir);
      expect(ready).toHaveBeenCalledOnce();
      const names = Array.from({ length: 20 }, (_, i) => `f${i}`);
      for (const [i, name] of names.entries()) {
        fs.writeFileSync(path.join(dir, name), 'x');
        // Another watch that starts meanwhile makes this one lose what is under way.
        if (round % 2 && i === 5) watch(folder(`beside-${round}`));
        await wait(5);
      }
      await vi.waitFor(
        () => expect(seen.has(null) || names.every((name) => seen.has(name))).toBe(true),
        { timeout: 5000 },
      );
      if (round % 2 === 0) expect(seen).not.toContain(null);
    }
  }, 30_000);

  it('goes on when its helper dies, and has the folder read again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = folder('work');
    const { seen, gone } = watch(dir);
    await wait(500);
    await vi.mocked(Worker).mock.instances.at(-1)?.terminate();
    await vi.waitFor(() => expect(seen).toContain(null));
    fs.writeFileSync(path.join(dir, 'before'), 'x');
    await vi.waitFor(() => expect(seen).toContain('before'), { timeout: 5000 });
    const helpers = vi.mocked(Worker).mock.instances.length;
    await vi.waitFor(() => expect(vi.mocked(Worker).mock.instances.length).toBe(helpers + 1), {
      timeout: 5000,
    });
    await wait(700);
    fs.writeFileSync(path.join(dir, 'after'), 'x');
    await vi.waitFor(() => expect(seen).toContain('after'), { timeout: 5000 });
    expect(warn).toHaveBeenCalledOnce();
    expect(gone).not.toHaveBeenCalled();
    warn.mockRestore();
  }, 20_000);

  it('watches also when the program was moved or deleted while it runs', async () => {
    const dir = folder('work');
    const program = process.execPath;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.execPath = path.join(base, 'deleted', 'node');
    vi.resetModules();
    try {
      const fresh = await import('./watch-dir');
      const seen = new Set<string | null>();
      open.push(fresh.watchDir(dir, { recursive: true }, (_, name) => seen.add(name), vi.fn()));
      await wait(700);
      fs.writeFileSync(path.join(dir, 'x'), 'x');
      await vi.waitFor(() => expect(seen).toContain('x'), { timeout: 5000 });
      expect(seen).not.toContain(null);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      process.execPath = program;
      warn.mockRestore();
    }
  }, 10_000);

  it('leaves no watch open that it could not finish opening, and has the folder read again', async () => {
    const { watch: real } = await vi.importActual<typeof import('node:fs')>('node:fs');
    const dir = folder('work');
    const closed = vi.fn();
    vi.mocked(fs.watch)
      .mockImplementationOnce(((...args: Parameters<typeof real>) =>
        real(...args).on('close', closed)) as typeof fs.watch)
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
      });
    const { seen } = watch(dir);
    await vi.waitFor(() => expect(seen).toContain(null), { timeout: 5000 });
    expect(closed).toHaveBeenCalledOnce();
    fs.writeFileSync(path.join(dir, 'x'), 'x');
    await vi.waitFor(() => expect(seen).toContain('x'), { timeout: 5000 });
  }, 10_000);

  it('tells of a change in a linked folder inside a watched one, or that one was missed', async () => {
    const project = folder('project');
    folder('elsewhere/deep');
    fs.symlinkSync(path.join(base, 'elsewhere'), path.join(project, 'link'));
    watch(project);
    await wait(500);
    for (const dir of [path.join(project, 'link', 'deep'), path.join(project, 'link')]) {
      const { seen } = watch(dir);
      fs.writeFileSync(path.join(dir, 'x'), 'x');
      await vi.waitFor(() => expect(seen.has('x') || seen.has(null)).toBe(true), { timeout: 3000 });
      await wait(500);
      fs.writeFileSync(path.join(dir, 'y'), 'x');
      await vi.waitFor(() => expect(seen).toContain('y'), { timeout: 3000 });
    }
  }, 10_000);

  it('names what changes in a folder opened through a link as seen from that folder', async () => {
    const src = folder('project/src');
    fs.symlinkSync(src, path.join(base, 'link'));
    watch(folder('project'));
    await wait(500);
    const { seen } = watch(path.join(base, 'link'));
    fs.mkdirSync(path.join(src, 'a'));
    fs.writeFileSync(path.join(src, 'a', 'x'), 'x');
    await vi.waitFor(() => expect(seen).toContain('a/x'), { timeout: 5000 });
    expect([...seen].filter((name) => name !== 'a' && name !== 'a/x')).toEqual([]);
  }, 10_000);

  it('throws at once for a folder that is not there', () => {
    expect(() => watch(path.join(base, 'missing'))).toThrow('ENOENT');
  });
});
