import { EventEmitter } from 'node:events';
import type * as fs from 'node:fs';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { folderKey } from '@conduit/workspace/folder-key';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { type FsFire, ProjectWatcher } from './project-watcher';

type Listener = (event: string, filename: string | Buffer | null) => void;

function setup(opts: { throwOn?: string[]; homeDir?: string } = {}) {
  const watches: {
    dir: string;
    cb: Listener;
    w: EventEmitter;
    closed: boolean;
    recursive?: boolean;
  }[] = [];
  const closed: string[] = [];
  const watch = (dir: string, o: { recursive?: boolean }, cb: Listener): fs.FSWatcher => {
    if (opts.throwOn?.includes(dir)) throw new Error(`ENOENT ${dir}`);
    const entry = { dir, cb, closed: false, w: new EventEmitter(), recursive: o.recursive };
    const close = () => {
      entry.closed = true;
      closed.push(dir);
    };
    watches.push(entry);
    return Object.assign(entry.w, { close }) as unknown as fs.FSWatcher;
  };
  const fires: FsFire[] = [];
  const suspects: string[][] = [];
  const logs: string[] = [];
  const paths: string[] = [];
  const lost: (readonly string[])[] = [];
  const live: (readonly string[])[] = [];
  // Windows event semantics (the `\\?\` self-name, `recursive` flags): the platform is pinned.
  const dirs: FsFire['dirs'][] = [];
  const onFire = (fire: FsFire) => {
    fires.push({ root: fire.root, folders: fire.folders });
    dirs.push(fire.dirs);
  };
  const pw = new ProjectWatcher(onFire, {
    debounceMs: 300,
    watch,
    platform: 'win32',
    homeDir: opts.homeDir ?? '/nobody',
    log: (m) => logs.push(m),
    onSuspect: (folders) => suspects.push(folders),
    onPath: (p) => paths.push(p),
    onLost: (folders) => lost.push(folders),
    onLive: (roots) => live.push(roots),
  });
  const open = () => watches.filter((x) => !x.closed);
  const emit = (dir: string, filename: string | null, event = 'change') => {
    const x = open().find((o) => o.dir === dir);
    if (!x) throw new Error(`no open watch on ${dir}`);
    x.cb(event, filename);
  };
  return { pw, watches, closed, fires, dirs, suspects, logs, paths, lost, live, open, emit };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('ProjectWatcher', () => {
  it('filters nested repo Git noise when only the containing workspace is watched', () => {
    const h = setup();
    h.pw.setFolders(['/workspace']);
    h.emit('/workspace', 'group/repo/.git/index.lock');
    h.emit('/workspace', 'group/repo/.git/objects/ab/cdef');
    h.emit('/workspace', 'group/repo/.git/logs/HEAD');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([]);
    h.emit('/workspace', 'group/repo/.git/index');
    h.emit('/workspace', 'group/repo/.git/refs/heads/main');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: '/workspace', folders: ['/workspace'] }]);
  });
  it('single folder: one watch, one fire per window {root:p, folders:[p]}', () => {
    const h = setup();
    h.pw.setFolders(['C:\\w\\p']);
    expect(h.watches.map((w) => w.dir)).toEqual(['C:\\w\\p']);
    h.emit('C:\\w\\p', 'a.ts');
    h.emit('C:\\w\\p', 'src\\b.ts');
    vi.advanceTimersByTime(299);
    expect(h.fires).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.fires).toEqual([{ root: 'C:\\w\\p', folders: ['C:\\w\\p'] }]);
    h.emit('C:\\w\\p', 'c.ts');
    vi.advanceTimersByTime(300);
    expect(h.fires).toHaveLength(2);
  });

  it('cwd inside home: one watch, ONE fire {root: cwd, folders: [cwd, home]}', () => {
    const h = setup();
    h.pw.setFolders(['/w/home/sub', '/w/home']);
    expect(h.watches.map((w) => w.dir)).toEqual(['/w/home']);
    h.emit('/w/home', 'sub/a.ts');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: '/w/home/sub', folders: ['/w/home/sub', '/w/home'] }]);
    h.emit('/w/home', 'other.ts');
    vi.advanceTimersByTime(300);
    expect(h.fires[1]).toEqual({ root: '/w/home', folders: ['/w/home'] });
  });

  it('change only under an attached root → {root: R, folders: [R]}', () => {
    const h = setup();
    h.pw.setFolders(['/w/home', '/x/R']);
    expect(h.watches.map((w) => w.dir)).toEqual(['/w/home', '/x/R']);
    h.emit('/x/R', 'new.txt');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: '/x/R', folders: ['/x/R'] }]);
    h.emit('/x/R', 'a');
    h.emit('/w/home', 'b');
    vi.advanceTimersByTime(300);
    expect(h.fires[1]).toEqual({ root: '/w/home', folders: ['/w/home', '/x/R'] });
  });

  it('home/sub/.git/objects change with cwd = home/sub is ignored', () => {
    const h = setup();
    h.pw.setFolders(['/w/home/sub', '/w/home']);
    h.emit('/w/home', 'sub/.git/objects/ab/cdef');
    h.emit('/w/home', 'sub\\.git\\index.lock');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([]);
    h.emit('/w/home', 'sub/.git/HEAD');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: '/w/home/sub', folders: ['/w/home/sub', '/w/home'] }]);
  });

  it('change in home/dist with cwd = home/dist fires', () => {
    const h = setup();
    h.pw.setFolders(['C:\\w\\Home\\dist', 'C:\\w\\Home']);
    h.emit('C:\\w\\Home', 'dist\\bundle.js');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([
      { root: 'C:\\w\\Home\\dist', folders: ['C:\\w\\Home\\dist', 'C:\\w\\Home'] },
    ]);
    h.pw.setFolders(['C:\\w\\Home']);
    h.emit('C:\\w\\Home', 'dist\\bundle.js');
    vi.advanceTimersByTime(300);
    expect(h.fires).toHaveLength(1);
  });

  it('10 000 events in a window → one fire, no path retained', () => {
    const h = setup();
    h.pw.setFolders(['/w/home', '/x/R']);
    for (let i = 0; i < 10_000; i++) h.emit(i % 2 ? '/w/home' : '/x/R', `f${i}.ts`);
    const retained = Object.values(h.pw).filter(
      (v) => (v instanceof Set || v instanceof Map || Array.isArray(v)) && collectionSize(v) > 2,
    );
    expect(retained).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: '/w/home', folders: ['/w/home', '/x/R'] }]);
  });

  it('null filename → every folder of that watch + onSuspect', () => {
    const h = setup();
    h.pw.setFolders(['/w/home/sub', '/x/R', '/w/home']);
    h.emit('/w/home', null);
    expect(h.suspects).toEqual([['/w/home/sub', '/w/home']]);
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: '/w/home/sub', folders: ['/w/home/sub', '/w/home'] }]);
  });

  it('onPath receives each non-ignored event path synchronously and nothing is retained', () => {
    const h = setup();
    h.pw.setFolders(['/w/home', '/x/R']);
    h.emit('/w/home', 'node_modules/x');
    expect(h.paths).toEqual([]);
    h.emit('/w/home', 'src\\a.ts');
    expect(h.paths).toEqual(['/w/home/src/a.ts']);
    for (let i = 0; i < 1000; i++) h.emit('/x/R', `f${i}.ts`);
    expect(h.paths).toHaveLength(1001);
    const retained = Object.values(h.pw).filter(
      (v) => (v instanceof Set || v instanceof Map || Array.isArray(v)) && collectionSize(v) > 2,
    );
    expect(retained).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: '/w/home', folders: ['/w/home', '/x/R'] }]);
  });

  it('a no-filename event calls onLost with every folder under the watch', () => {
    const h = setup();
    h.pw.setFolders(['/w/home/sub', '/x/R', '/w/home']);
    h.emit('/w/home', null);
    expect(h.lost).toEqual([['/w/home/sub', '/w/home']]);
    expect(h.suspects).toEqual([['/w/home/sub', '/w/home']]);
  });

  it('a vanished watch and a throwing open both call onLost, and the root drops out of onLive', () => {
    const h = setup({ throwOn: ['/gone'] });
    h.pw.setFolders(['/w/home', '/x/R', '/gone']);
    expect(h.lost).toEqual([['/gone']]);
    expect(h.live.at(-1)).toEqual(['/w/home', '/x/R']);
    h.watches[1].w.emit('error', new Error('EPERM'));
    expect(h.lost).toEqual([['/gone'], ['/x/R']]);
    expect(h.live.at(-1)).toEqual(['/w/home']);
  });

  it('a root that keeps failing to open is marked lost once, until it opens again or leaves the set', () => {
    const throwOn = ['/gone'];
    const h = setup({ throwOn });
    h.pw.setFolders(['/w/home', '/gone']);
    h.pw.setFolders(['/w/home', '/gone', '/x/R']);
    expect(h.lost).toEqual([['/gone']]);
    h.pw.setFolders(['/w/home']);
    h.pw.setFolders(['/w/home', '/gone']);
    h.pw.setFolders(['/w/home', '/gone']);
    expect(h.lost).toEqual([['/gone'], ['/gone']]);
    expect(h.suspects).toEqual([['/gone'], ['/gone']]);
    throwOn.length = 0;
    h.pw.setFolders(['/w/home', '/gone']);
    expect(h.open().map((w) => w.dir)).toEqual(['/w/home', '/gone']);
    h.open()
      .find((w) => w.dir === '/gone')
      ?.w.emit('error', new Error('EPERM'));
    throwOn.push('/gone');
    h.pw.setFolders(['/w/home', '/gone']);
    h.pw.setFolders(['/w/home', '/gone']);
    expect(h.lost).toEqual([['/gone'], ['/gone'], ['/gone']]);
  });

  it('onLive reports only successfully opened watch roots, not the requested set', () => {
    const h = setup({ throwOn: ['/gone'] });
    h.pw.setFolders(['/w/home/sub', '/w/home', '/gone']);
    expect(h.live).toEqual([['/w/home']]);
    h.pw.setFolders(['/w/home']);
    expect(h.live.at(-1)).toEqual(['/w/home']);
    h.pw.stop();
    expect(h.live.at(-1)).toEqual([]);
  });

  it('watch error → onSuspect(its folders), watch dropped', () => {
    const h = setup();
    h.pw.setFolders(['/w/home/sub', '/w/home', '/x/R']);
    h.watches[0].w.emit('error', new Error('EPERM'));
    expect(h.suspects).toEqual([['/w/home/sub', '/w/home']]);
    expect(h.closed).toEqual(['/w/home']);
    expect(h.open().map((w) => w.dir)).toEqual(['/x/R']);
    h.pw.setFolders(['/w/home/sub', '/w/home', '/x/R']);
    expect(h.open().map((w) => w.dir)).toEqual(['/x/R', '/w/home']);
  });

  // Measured on Windows (Node 24 / Electron 43): once a watched directory is deleted, libuv
  // reports ~35 000 `rename` events a second naming the directory's own `\\?\` path until the
  // watch is closed, and never an 'error'.
  it('the watched folder itself vanishing → one onSuspect, its watch closed, no fire', () => {
    const h = setup();
    h.pw.setFolders(['C:\\w\\home', 'C:\\x\\R']);
    for (let i = 0; i < 1000; i++) {
      h.open()
        .find((w) => w.dir === 'C:\\x\\R')
        ?.cb('rename', '\\\\?\\C:\\x\\R');
    }
    expect(h.suspects).toEqual([['C:\\x\\R']]);
    expect(h.closed).toEqual(['C:\\x\\R']);
    expect(h.open().map((w) => w.dir)).toEqual(['C:\\w\\home']);
    vi.advanceTimersByTime(3000);
    expect(h.fires).toEqual([]);
  });

  it('a vanished UNC folder is recognised through its \\\\?\\UNC\\ spelling', () => {
    const h = setup();
    h.pw.setFolders(['\\\\srv\\Share\\R']);
    h.watches[0].cb('rename', '\\\\?\\UNC\\srv\\share\\R');
    expect(h.suspects).toEqual([['\\\\srv\\Share\\R']]);
    expect(h.open()).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([]);
  });

  it('an entry under the folder named like the folder is still an ordinary change', () => {
    const h = setup();
    h.pw.setFolders(['C:\\x\\R']);
    h.emit('C:\\x\\R', 'R');
    vi.advanceTimersByTime(300);
    expect(h.suspects).toEqual([]);
    expect(h.fires).toEqual([{ root: 'C:\\x\\R', folders: ['C:\\x\\R'] }]);
  });

  it('a folder whose watch throws is reported suspect and the rest still watch', () => {
    const h = setup({ throwOn: ['/gone'] });
    h.pw.setFolders(['/w/home', '/gone']);
    expect(h.suspects).toEqual([['/gone']]);
    expect(h.open().map((w) => w.dir)).toEqual(['/w/home']);
  });

  it('same set → no new watch; dropped folder closes its watch', () => {
    const h = setup();
    h.pw.setFolders(['/w/home', '/x/R']);
    h.pw.setFolders(['/w/home/', '/x/R']);
    expect(h.watches).toHaveLength(2);
    h.pw.setFolders(['/w/home']);
    expect(h.closed).toEqual(['/x/R']);
    h.pw.setFolders(['/w']);
    expect(h.closed).toEqual(['/x/R', '/w/home']);
    expect(h.open().map((w) => w.dir)).toEqual(['/w']);
    h.pw.stop();
    expect(h.open()).toEqual([]);
  });

  it('a pending window survives a re-registration and reports current spellings', () => {
    const h = setup();
    h.pw.setFolders(['/w/home', '/x/R']);
    h.emit('/x/R', 'a');
    h.pw.setFolders(['/x/R/sub', '/x/R']);
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: '/x/R', folders: ['/x/R'] }]);
  });

  it('duplicate spellings dedupe by key, first wins', () => {
    const h = setup();
    h.pw.setFolders(['C:\\W\\Home', 'c:/w/home/']);
    expect(h.watches.map((w) => w.dir)).toEqual(['C:\\W\\Home']);
    h.emit('C:\\W\\Home', 'x');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: 'C:\\W\\Home', folders: ['C:\\W\\Home'] }]);
  });
});

function collectionSize(v: Set<unknown> | Map<unknown, unknown> | unknown[]): number {
  return Array.isArray(v) ? v.length : v.size;
}

describe('ProjectWatcher — a home directory or filesystem root', () => {
  const HOME = 'C:\\Users\\me';
  const APP = 'C:\\Users\\me\\src\\app';

  it('is watched top-level only; a project or repo inside it keeps its own recursive watch', () => {
    const h = setup({ homeDir: HOME });
    h.pw.setFolders(['C:/users/ME', APP, 'C:\\w\\p']);
    expect(h.open().map((w) => [w.dir, w.recursive])).toEqual([
      ['C:/users/ME', false],
      [APP, true],
      ['C:\\w\\p', true],
    ]);
  });

  it('a filesystem root is top-level only too, and does not fold the folders under it', () => {
    const h = setup();
    h.pw.setFolders(['D:\\', 'D:\\repo', '/', '/srv/x']);
    expect(h.open().map((w) => [w.dir, w.recursive])).toEqual([
      ['D:\\', false],
      ['D:\\repo', true],
      ['/', false],
      ['/srv/x', true],
    ]);
  });

  it('a folder above home still folds home into its recursive watch', () => {
    const h = setup({ homeDir: HOME });
    h.pw.setFolders([HOME, 'C:\\Users']);
    expect(h.open().map((w) => [w.dir, w.recursive])).toEqual([['C:\\Users', true]]);
  });

  it('onLive reports only recursive roots: the top-level watch covers no repo below it', () => {
    const h = setup({ homeDir: HOME });
    h.pw.setFolders([HOME, APP]);
    expect(h.live.at(-1)).toEqual(['c:/users/me/src/app']);
  });

  it('an unreliable top-level watch is suspect for home alone, not every folder under it', () => {
    const h = setup({ homeDir: HOME });
    h.pw.setFolders([HOME, APP]);
    h.emit(HOME, null);
    expect(h.suspects).toEqual([[HOME]]);
    expect(h.lost).toEqual([[HOME]]);
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: HOME, folders: [HOME] }]);
  });

  it('a change under the nested project reports both it and home; a top-level one, home', () => {
    const h = setup({ homeDir: HOME });
    h.pw.setFolders([HOME, APP]);
    h.emit(APP, 'a.ts');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: HOME, folders: [HOME, APP] }]);
    h.emit(HOME, 'notes.txt');
    vi.advanceTimersByTime(300);
    expect(h.fires[1]).toEqual({ root: HOME, folders: [HOME] });
  });

  it('a dot entry at the top of home is dropped whole: no fire, no path, no suspect', () => {
    const h = setup({ homeDir: HOME });
    h.pw.setFolders([HOME]);
    h.emit(HOME, '.claude.json');
    h.emit(HOME, '.claude.json.tmp.123');
    h.emit(HOME, '.bash_history');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([]);
    expect(h.paths).toEqual([]);
    expect(h.suspects).toEqual([]);
    expect(h.lost).toEqual([]);
  });

  it('a non-dot top-level entry of home still fires', () => {
    const h = setup({ homeDir: HOME });
    h.pw.setFolders([HOME]);
    h.emit(HOME, '.claude.json');
    h.emit(HOME, 'notes.txt');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: HOME, folders: [HOME] }]);
    expect(h.paths).toHaveLength(1);
    expect(h.paths[0]).toMatch(/notes\.txt$/);
  });

  it('a dot entry under a non-broad root still fires', () => {
    const h = setup({ homeDir: HOME });
    h.pw.setFolders([APP]);
    h.emit(APP, '.env');
    vi.advanceTimersByTime(300);
    expect(h.fires).toEqual([{ root: APP, folders: [APP] }]);
  });
});

describe('ProjectWatcher — the folders whose lists changed', () => {
  const A = 'C:\\w\\App';
  function watching() {
    const h = setup();
    h.pw.setFolders([A]);
    const [{ dir }] = h.open();
    return {
      ...h,
      made: (name: string) => h.emit(dir, name, 'rename'),
      saved: (name: string | null) => h.emit(dir, name),
      fire() {
        vi.advanceTimersByTime(300);
        return h.dirs.at(-1);
      },
    };
  }

  it('names the folder that holds a new, renamed or deleted entry, once', () => {
    const h = watching();
    h.made('Src\\ui\\a.ts');
    h.made('Src\\ui\\b.ts');
    h.made('top.ts');
    h.saved('Src\\c.ts');
    expect(h.fire()).toEqual([`${A}/Src/ui`, A]);
    h.saved('Src\\c.ts');
    expect(h.fire()).toEqual([]);
  });

  it('names none for a write inside .git or an ignored folder, but does for that folder itself', () => {
    const h = watching();
    h.made('.git\\index');
    h.made('node_modules\\x\\y.js');
    h.made('web\\node_modules');
    h.saved('a.ts');
    expect(h.fire()).toEqual([`${A}/web`]);
  });

  it.each([
    [
      'too many changed',
      (h: ReturnType<typeof watching>) => {
        for (let i = 0; i <= 200; i++) h.made(`d${i}\\x`);
      },
    ],
    ['the system lost events', (h: ReturnType<typeof watching>) => h.saved(null)],
    ['what is ignored changed', (h: ReturnType<typeof watching>) => h.saved('lib\\.gitignore')],
  ])('says it does not know when %s, and knows again afterwards', (_, lose) => {
    const h = watching();
    h.made('a\\b');
    lose(h);
    h.made('a\\c');
    expect(h.fire()).toBeUndefined();
    h.made('a\\d');
    expect(h.fire()).toEqual([`${A}/a`]);
  });
});

it('tells of a folder again once all of it is watched, when that took a while', async () => {
  vi.useRealTimers();
  const root = testTempDir('watcher-');
  mkdirSync(join(root, 'a/b'), { recursive: true });
  const opened: string[] = [];
  const watch = (dir: string) => {
    opened.push(dir);
    return Object.assign(new EventEmitter(), { close() {} }) as unknown as fs.FSWatcher;
  };
  const run = (platform: NodeJS.Platform) => {
    const [fires, ready, suspects] = [vi.fn(), vi.fn(), vi.fn()];
    const opts = { debounceMs: 1, watch, onReady: ready, onSuspect: suspects, homeDir: '/nobody' };
    const watcher = new ProjectWatcher(fires, { ...opts, platform });
    watcher.setFolders([root]);
    return { fires, ready, suspects, watcher };
  };
  const linux = run('linux');
  expect(linux.ready).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(linux.fires).toHaveBeenCalledOnce());
  expect(opened).toHaveLength(3);
  // No folder names: which of them changed meanwhile isn't known.
  expect(linux.fires.mock.lastCall?.[0]).toEqual({ root, folders: [root] });
  expect(linux.ready.mock.calls).toEqual([[folderKey(root), [root]]]);
  expect(linux.suspects).not.toHaveBeenCalled();
  linux.watcher.stop();

  const windows = run('win32');
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(windows.fires).not.toHaveBeenCalled();
  expect(windows.ready.mock.calls).toEqual([[folderKey(root), []]]);
  windows.watcher.stop();
});
