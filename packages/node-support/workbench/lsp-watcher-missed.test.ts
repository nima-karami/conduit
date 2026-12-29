// A watch that says "a change may have gone unseen" (an event without a name): the server is told
// what is different. The folder is real, the watch is a stand-in, so it runs everywhere.
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  compileIgnoredDirs,
  compileRootMarkers,
  compileWatchGlobs,
  PYTHON_SERVER,
} from '@conduit/workspace/lsp-registry';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type LspWatcherHandle, watchServerRoot } from './lsp-watcher';
import type { ReadDir } from './server-files';

const filter = {
  matches: compileWatchGlobs(PYTHON_SERVER.watchGlobs, PYTHON_SERVER.watchIgnoreDirs),
  isMarker: compileRootMarkers(PYTHON_SERVER),
  skips: compileIgnoredDirs(PYTHON_SERVER.watchIgnoreDirs),
};
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

let root: string;
let handle: LspWatcherHandle | undefined;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-missed-')));
  // Takes away the 2 s that file times may lag, so that a file from just before counts as old.
  const now = Date.now;
  vi.spyOn(Date, 'now').mockImplementation(() => now() + 2000);
});
afterEach(() => {
  handle?.close();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});
const at = (rel: string) => path.join(root, rel);
function write(...rels: string[]) {
  for (const rel of rels) {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), 'x');
  }
}
const readDir: ReadDir = (dir) => fs.promises.readdir(dir, { withFileTypes: true });

function setup(read: ReadDir = readDir) {
  let listener: (event: string, name: string | null) => void = () => {};
  const watcher = Object.assign(new EventEmitter(), { close() {} });
  const told: [string, number][][] = [];
  const reads = vi.fn(read);
  const onMarker = vi.fn();
  const log = vi.fn();
  handle = watchServerRoot(
    root,
    filter,
    (changes) =>
      void told.push(
        changes.map((c) => [path.relative(root, c.path).replaceAll('\\', '/'), c.type]),
      ),
    onMarker,
    vi.fn(),
    {
      watch: ((_dir: string, _opts: unknown, cb: typeof listener) => {
        listener = cb;
        return watcher;
      }) as unknown as typeof fs.watch,
      platform: 'win32',
      readDir: reads,
      log,
    },
  );
  return {
    told,
    reads,
    onMarker,
    log,
    emit: (event: string, name: string | null) => listener(event, name),
    missed: () => listener('change', null),
    all: () => told.flat().sort(([a], [b]) => a.localeCompare(b)),
  };
}
const settled = () => wait(100);

/** A look that waits at its first folder until it is let go. */
function held() {
  let hold: Promise<void> | undefined;
  let release = () => {};
  return {
    read: (async (dir) => {
      const entries = await readDir(dir);
      await hold;
      return entries;
    }) satisfies ReadDir,
    hold() {
      hold = new Promise((done) => {
        release = done;
      });
    },
    release() {
      hold = undefined;
      release();
    },
  };
}

it('tells what is new, changed and gone, and nothing else', async () => {
  write('same.py', 'pkg/changed.py', 'pkg/gone.py', 'moved/a.py');
  await settled();
  const s = setup();
  await settled();
  expect(s.told).toEqual([]);
  write('pkg/new.py', 'pkg/changed.py', 'notes.txt');
  fs.rmSync(at('pkg/gone.py'));
  fs.renameSync(at('moved'), at('there'));
  // A Mac's file times have fractions of a millisecond and the clock has none, so a file from the look's own
  // millisecond counts as changed after it and is told twice.
  await wait(5);
  s.missed();
  await settled();
  expect(s.all()).toEqual([
    ['moved/a.py', 3],
    ['pkg/changed.py', 2],
    ['pkg/gone.py', 3],
    ['pkg/new.py', 1],
    ['there/a.py', 1],
  ]);
  expect(s.onMarker).not.toHaveBeenCalled();
  s.missed();
  await settled();
  expect(s.told).toHaveLength(1);
});

it('sends nothing when nothing changed, nor what an earlier look told', async () => {
  write('a.py');
  await settled();
  const s = setup();
  await settled();
  s.missed();
  await settled();
  expect(s.told).toEqual([]);
  write('b.py');
  await settled();
  s.missed();
  await settled();
  s.missed();
  await settled();
  expect(s.told).toEqual([[['b.py', 1]]]);
});

it('knows what the watch itself told', async () => {
  const s = setup();
  await settled();
  write('a.py');
  s.emit('rename', 'a.py');
  await wait(300);
  fs.rmSync(at('a.py'));
  s.missed();
  await settled();
  expect(s.told).toEqual([[['a.py', 1]], [['a.py', 3]]]);
});

it('reports a root marker that came or went', async () => {
  write('pyproject.toml');
  await settled();
  const s = setup();
  await settled();
  fs.rmSync(at('pyproject.toml'));
  s.missed();
  await settled();
  expect(s.told).toEqual([[['pyproject.toml', 3]]]);
  expect(s.onMarker).toHaveBeenCalledOnce();
});

it('walks no folder the watch ignores, and follows no link', async () => {
  write('a.py', 'node_modules/x/b.py', '.git/hooks/c.py', '.venv/lib/d.py', 'src/deep/e.py');
  fs.symlinkSync(root, at('src/circle'), 'junction');
  const s = setup();
  await settled();
  s.missed();
  await settled();
  const seen = new Set(s.reads.mock.calls.map(([dir]) => path.relative(root, dir)));
  expect([...seen].sort()).toEqual(['', 'src', path.join('src', 'deep')]);
});

it('looks once more, not more often, when told again during a look', async () => {
  const disk = held();
  const s = setup(disk.read);
  await settled();
  s.reads.mockClear();
  disk.hold();
  s.missed();
  await settled();
  for (let i = 0; i < 5; i++) s.missed();
  write('a.py');
  await settled();
  expect(s.reads).toHaveBeenCalledTimes(1);
  disk.release();
  await settled();
  expect(s.reads).toHaveBeenCalledTimes(2);
  expect(s.all()).toEqual([['a.py', 1]]);
});

it('starts at once, and loses no change during the first look', async () => {
  write('changed.py', 'same.py');
  await settled();
  const disk = held();
  disk.hold();
  const s = setup(disk.read);
  await settled();
  write('changed.py', 'new.py');
  s.missed();
  await settled();
  expect(s.told).toEqual([]);
  disk.release();
  await settled();
  // `changed.py` was there before, so it isn't new.
  expect(s.all()).toEqual([
    ['changed.py', 2],
    ['new.py', 1],
  ]);
});

it('believes the watch about what it told during a look', async () => {
  write('gone.py');
  await settled();
  const disk = held();
  const s = setup(disk.read);
  await settled();
  disk.hold();
  s.missed();
  await settled();
  fs.rmSync(at('gone.py'));
  write('new.py');
  s.emit('rename', 'gone.py');
  s.emit('rename', 'new.py');
  await wait(300);
  disk.release();
  await settled();
  expect(s.told).toEqual([
    [
      ['gone.py', 3],
      ['new.py', 1],
    ],
  ]);
});

it('tells what the watch reported just before the look first', async () => {
  const s = setup();
  await settled();
  write('a.py');
  s.emit('rename', 'a.py');
  s.missed();
  await wait(300);
  expect(s.told).toEqual([[['a.py', 1]]]);
});

it('stops with its server, and sends nothing after that', async () => {
  write('sub/a.py');
  const disk = held();
  const s = setup(disk.read);
  await settled();
  s.reads.mockClear();
  disk.hold();
  s.missed();
  await settled();
  fs.rmSync(at('sub/a.py'));
  s.missed();
  handle?.close();
  disk.release();
  await settled();
  expect(s.told).toEqual([]);
  expect(s.reads).toHaveBeenCalledTimes(1);
});

it('takes a folder that cannot be read for unknown, not for empty', async () => {
  write('open/a.py', 'shut/b.py', 'shut/deep/c.py');
  await settled();
  let shut = '';
  const s = setup((dir) => (dir === shut ? Promise.reject(new Error('EIO')) : readDir(dir)));
  await settled();
  shut = at('shut');
  fs.rmSync(at('open/a.py'));
  fs.rmSync(at('shut/b.py'));
  write('shut/deep/c.py');
  await settled();
  s.missed();
  await settled();
  expect(s.told).toEqual([[['open/a.py', 3]]]);
  shut = '';
  s.missed();
  await settled();
  expect(s.told.slice(1).flat()).toEqual(
    expect.arrayContaining([
      ['shut/b.py', 3],
      ['shut/deep/c.py', 2],
    ]),
  );
});

it('does not call files new that the first look could not reach', async () => {
  write('shut/a.py');
  await settled();
  let shut = at('shut');
  const s = setup((dir) => (dir === shut ? Promise.reject(new Error('EIO')) : readDir(dir)));
  await settled();
  s.missed();
  await settled();
  shut = '';
  s.missed();
  await settled();
  expect(s.told).toEqual([]);
  fs.rmSync(at('shut/a.py'));
  s.missed();
  await settled();
  expect(s.told).toEqual([[['shut/a.py', 3]]]);
});

it('sends nothing when the whole folder is away, or an empty one is in its place', async () => {
  write('a.py');
  await settled();
  const s = setup();
  await settled();
  const away = `${root}-away`;
  fs.renameSync(root, away);
  s.missed();
  await settled();
  fs.mkdirSync(root);
  s.missed();
  await settled();
  expect(s.told).toEqual([]);
  expect(s.log).toHaveBeenCalledTimes(2);
  fs.rmdirSync(root);
  fs.renameSync(away, root);
  fs.rmSync(at('a.py'));
  s.missed();
  await settled();
  expect(s.told).toEqual([[['a.py', 3]]]);
});

it('sends many changes in pieces', async () => {
  const s = setup();
  await settled();
  write(...Array.from({ length: 1500 }, (_, i) => `f${i}.py`));
  s.missed();
  await vi.waitFor(() => expect(s.told.map((piece) => piece.length)).toEqual([1000, 500]));
});
