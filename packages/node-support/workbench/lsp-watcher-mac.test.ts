import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import { compileRootMarkers, compileWatchGlobs, GO_SERVER } from '@conduit/workspace/lsp-registry';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchDir } from '../watch-dir';
import { type WatchedChange, watchServerRoot } from './lsp-watcher';

vi.mock('node:worker_threads', { spy: true });

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const filter = {
  matches: compileWatchGlobs(GO_SERVER.watchGlobs),
  isMarker: compileRootMarkers(GO_SERVER),
  skips: () => false,
};

describe.skipIf(process.platform !== 'darwin')('watchServerRoot on a Mac', () => {
  let base: string;
  let open: { close(): void }[];
  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-watch-')));
    open = [];
  });
  afterEach(() => {
    for (const watch of open) watch.close();
    fs.rmSync(base, { recursive: true, force: true });
  });
  function folder(name: string) {
    const dir = path.join(base, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  function server(name: string) {
    const dir = folder(name);
    for (const file of ['changed.go', 'deleted.go']) fs.writeFileSync(path.join(dir, file), 'a');
    return dir;
  }
  function watchServer(dir: string) {
    const told = new Map<string, number>();
    const onChanges = (changes: WatchedChange[]) => {
      for (const change of changes) told.set(path.basename(change.path), change.type);
    };
    open.push(watchServerRoot(dir, filter, onChanges, vi.fn(), vi.fn()));
    return told;
  }
  const watch = (dir: string) => open.push(watchDir(dir, { recursive: true }, vi.fn(), vi.fn()));
  /** What was there before is remembered by the first look, so only a watch that ran a while knows it. */
  function work(dir: string, remove = true) {
    fs.writeFileSync(path.join(dir, 'changed.go'), 'bb');
    fs.writeFileSync(path.join(dir, 'created.go'), 'a');
    if (remove) fs.rmSync(path.join(dir, 'deleted.go'));
  }

  it('tells the server what changed as the watch helper died', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = server('work');
    await wait(300);
    const told = watchServer(dir);
    await wait(500);
    work(dir);
    await vi.mocked(Worker).mock.instances.at(-1)?.terminate();
    await vi.waitFor(
      () => {
        expect([...told.keys()].sort()).toEqual(['changed.go', 'created.go', 'deleted.go']);
        expect(told.get('deleted.go')).toBe(3);
      },
      { timeout: 3000 },
    );
    warn.mockRestore();
  }, 10_000);

  it('tells the server what changed outside every open project as another watch started', async () => {
    const dir = folder('outside');
    const told = watchServer(dir);
    const files = Array.from({ length: 60 }, (_, i) => `f${i}.go`);
    for (const [i, file] of files.entries()) {
      await wait(1);
      fs.writeFileSync(path.join(dir, file), 'a');
      if (i % 6 === 5) watch(folder(`project-${i}`));
    }
    await vi.waitFor(() => expect(files.filter((file) => !told.has(file))).toEqual([]), {
      timeout: 3000,
    });
  }, 10_000);

  it('tells the server what changed behind a link inside a watched project', async () => {
    server('elsewhere/deep');
    fs.symlinkSync(path.join(base, 'elsewhere'), path.join(folder('project'), 'link'));
    watch(path.join(base, 'project'));
    await wait(500);
    const dir = path.join(base, 'project', 'link', 'deep');
    const told = watchServer(dir);
    work(dir, false);
    await vi.waitFor(
      () => expect([...told.keys()]).toEqual(expect.arrayContaining(['changed.go', 'created.go'])),
      { timeout: 3000 },
    );
  }, 10_000);
});
