import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createSharedWatches,
  DRAIN_MS,
  type HelperEvents,
  type Place,
  RESTART_MS,
  SETTLE_MS,
} from './shared-watches';

interface Started {
  dirs: string[];
  on: Omit<HelperEvents, 'live'> & { live(reals?: readonly string[]): void };
  finish: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

function setup() {
  const started: Started[] = [];
  const bridges: {
    dir: string;
    event: (event: string, filename: string | null) => void;
    close: ReturnType<typeof vi.fn>;
  }[] = [];
  const log = vi.fn();
  const watches = createSharedWatches(
    (places, on) => {
      const helper = { finish: vi.fn(), stop: vi.fn() };
      const dirs = places.map((place) => place.dir);
      started.push({
        dirs,
        on: { ...on, live: (reals = dirs) => on.live(reals) },
        ...helper,
      });
      return helper;
    },
    ({ dir }, event) => {
      const close = vi.fn();
      bridges.push({ dir, event, close });
      return { close };
    },
    log,
  );
  function add(dir: string, recursive = true) {
    const listener = { event: vi.fn(), gone: vi.fn(), missed: vi.fn() };
    return {
      ...listener,
      close: watches.add({ dir, recursive } satisfies Place, listener).close,
    };
  }
  const settle = () => vi.advanceTimersByTime(SETTLE_MS);
  /** The newest helper runs, and the one before it has told everything. */
  function goLive() {
    settle();
    started.at(-1)?.on.live();
    started.at(-2)?.on.ended();
    vi.advanceTimersByTime(DRAIN_MS + 1);
  }
  const open = () => bridges.filter((b) => !b.close.mock.calls.length).map((b) => b.dir);
  return { started, bridges, open, log, add, settle, goLive };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('makes one helper of starts and stops that come together', () => {
  const { started, add, settle } = setup();
  add('/a');
  add('/b').close();
  add('/c');
  add('/a');
  settle();
  expect(started.map((helper) => helper.dirs)).toEqual([['/a', '/c']]);
});

it('lets the helper before go on until the new one is live', () => {
  const { started, add, settle, goLive } = setup();
  const a = add('/a');
  goLive();
  add('/b');
  settle();
  expect(started[1].dirs).toEqual(['/a', '/b']);
  started[0].on.events([[0, 'rename', 'early']]);
  expect(started[0].finish).not.toHaveBeenCalled();
  started[1].on.live();
  expect(started[0].finish).toHaveBeenCalledOnce();
  expect(started[0].stop).not.toHaveBeenCalled();
  started[0].on.events([[0, 'rename', 'late']]);
  started[1].on.events([[0, 'rename', 'new']]);
  expect(a.event.mock.calls.map(([, name]) => name)).toEqual(['early', 'late', 'new']);
});

it('has two helpers at most, and then watches what was asked for meanwhile', () => {
  const { started, add, settle, goLive } = setup();
  add('/a');
  goLive();
  add('/b');
  settle();
  add('/c');
  started[1].on.live();
  add('/d');
  settle();
  expect(started).toHaveLength(2);
  started[0].on.ended();
  settle();
  expect(started[2].dirs).toEqual(['/a', '/b', '/c', '/d']);
});

it('watches a new folder itself until the helper has it', () => {
  const { started, bridges, open, add, settle, goLive } = setup();
  const a = add('/a');
  bridges[0].event('rename', 'x');
  expect(a.event.mock.calls).toEqual([['rename', 'x']]);
  settle();
  started[0].on.live();
  expect(open()).toEqual(['/a']);
  vi.advanceTimersByTime(DRAIN_MS + 1);
  expect(open()).toEqual([]);
  add('/b');
  expect(open()).toEqual(['/b']);
  goLive();
  expect(open()).toEqual([]);
  expect(a.missed).not.toHaveBeenCalled();
});

it('has a folder read again whose first moments another start disturbed', () => {
  const { add, goLive } = setup();
  const [a, together] = [add('/a'), add('/b')];
  vi.advanceTimersByTime(1);
  const later = add('/c');
  goLive();
  expect(a.missed).toHaveBeenCalledOnce();
  expect(together.missed).toHaveBeenCalledOnce();
  expect(later.missed).not.toHaveBeenCalled();
});

it('has a folder read again whose bridge another start disturbed just after the helper had it', () => {
  const { started, add, settle, goLive } = setup();
  const [a, gone] = [add('/a'), add('/b')];
  settle();
  started[0].on.live();
  gone.close();
  add('/c');
  add('/d');
  expect(a.missed).toHaveBeenCalledOnce();
  expect(gone.missed).not.toHaveBeenCalled();
  goLive();
  // By now all it held is told.
  add('/e');
  expect(a.missed).toHaveBeenCalledOnce();
});

it('has nothing read again for watches that start together', () => {
  const { add, goLive } = setup();
  const both = [add('/a'), add('/b')];
  goLive();
  for (const watch of both) expect(watch.missed).not.toHaveBeenCalled();
});

it('closes no bridge while another one is needed', () => {
  const { started, open, add, settle } = setup();
  add('/a');
  settle();
  add('/b');
  started[0].on.live();
  vi.advanceTimersByTime(DRAIN_MS * 2);
  expect(open()).toEqual(['/a', '/b']);
  started[1].on.live();
  vi.advanceTimersByTime(DRAIN_MS + 1);
  expect(open()).toEqual([]);
});

it('sees a folder through one around it, also when that one is given up', () => {
  const { started, open, add, goLive } = setup();
  const root = add('/work');
  goLive();
  const git = add('/work/.git');
  const top = add('/work/src', false);
  expect(open()).toEqual([]);
  root.close();
  started[0].on.events([
    [0, 'rename', '.git/HEAD'],
    [0, 'rename', 'src/a.ts'],
    [0, 'rename', 'src/deep/b.ts'],
    [0, 'rename', 'other.ts'],
    [0, 'rename', '.git'],
  ]);
  expect(git.event.mock.calls).toEqual([['rename', 'HEAD']]);
  expect(top.event.mock.calls).toEqual([['rename', 'a.ts']]);
  expect(root.event).not.toHaveBeenCalled();
  goLive();
  expect(git.missed).not.toHaveBeenCalled();
  // Its own watch reports it now, and the one around it no longer does.
  started[1].on.events([[0, 'change', 'index']]);
  expect(git.event).toHaveBeenLastCalledWith('change', 'index');
});

it('tells a folder that has its own watch of a change once', () => {
  const { started, add, goLive } = setup();
  add('/work');
  const git = add('/work/.git');
  goLive();
  started[0].on.events([
    [0, 'change', '.git/index'],
    [1, 'change', 'index'],
  ]);
  expect(git.event.mock.calls).toEqual([['change', 'index']]);
});

it('has a folder read again that only seemed to be a part of a watched one', () => {
  const { started, add, settle, goLive } = setup();
  add('/work');
  goLive();
  const [linked, plain] = [add('/work/link/deep'), add('/work/src')];
  settle();
  started[1].on.live(['/work', '/elsewhere/deep', '/work/src']);
  expect(linked.missed).toHaveBeenCalledOnce();
  expect(plain.missed).not.toHaveBeenCalled();
});

it('has nothing read again in a project that was opened through a link', () => {
  const { started, add, settle } = setup();
  add('/link');
  settle();
  started[0].on.live(['/real']);
  const inside = add('/link/src');
  settle();
  started[1].on.live(['/real', '/real/src']);
  expect(inside.missed).not.toHaveBeenCalled();
});

it('has a linked folder read again that was asked for while a helper started', () => {
  const { started, add, settle } = setup();
  add('/work');
  settle();
  const linked = add('/work/link');
  started[0].on.live(['/work']);
  settle();
  started[1].on.live(['/work', '/elsewhere']);
  expect(linked.missed).toHaveBeenCalledOnce();
});

it('does not take a folder for a part of one with a longer or shorter name', () => {
  const { started, open, add, goLive } = setup();
  add('/work');
  goLive();
  const other = add('/workshop');
  started[0].on.events([[0, 'rename', '../workshop/a']]);
  expect(other.event).not.toHaveBeenCalled();
  expect(open()).toEqual(['/workshop']);
});

it('bridges a folder that loses its cover before the helper has it', () => {
  const { started, open, add, settle, goLive } = setup();
  const root = add('/work');
  goLive();
  root.close();
  add('/b');
  settle();
  const git = add('/work/.git');
  expect(open()).toEqual(['/b']);
  started[1].on.live();
  // The helper before it still covers the folder while the bridge starts, so nothing is missed.
  expect(open()).toContain('/work/.git');
  expect(started[0].finish).toHaveBeenCalledOnce();
  started[0].on.ended();
  settle();
  expect(started[2].dirs).toEqual(['/b', '/work/.git']);
  started[2].on.live();
  expect(git.missed).not.toHaveBeenCalled();
});

it('ends one watch whose folder is gone, and keeps the others', () => {
  const { started, add, settle, goLive } = setup();
  const [a, b, c] = [add('/a'), add('/b'), add('/c')];
  goLive();
  started[0].on.failed(0, Object.assign(new Error('gone'), { code: 'ENOENT' }));
  const refused = Object.assign(new Error('no'), { code: 'EACCES' });
  started[0].on.failed(1, refused);
  expect(a.gone.mock.calls).toEqual([[undefined]]);
  expect(b.gone.mock.calls).toEqual([[refused]]);
  started[0].on.events([[2, 'rename', 'x']]);
  expect(c.event).toHaveBeenCalledOnce();
  settle();
  expect(started).toHaveLength(1);
});

it('watches itself when a helper died, says so once, has every folder read again, and starts another', () => {
  const { started, bridges, open, log, add, goLive } = setup();
  const a = add('/a');
  goLive();
  const died = new Error('died');
  started[0].on.ended(died);
  expect(a.missed).toHaveBeenCalledOnce();
  expect(open()).toEqual(['/a']);
  bridges[1].event('rename', 'meanwhile');
  expect(a.event).toHaveBeenLastCalledWith('rename', 'meanwhile');
  vi.advanceTimersByTime(RESTART_MS);
  started[1].on.ended(died);
  vi.advanceTimersByTime(RESTART_MS);
  expect(log.mock.calls).toEqual([[died]]);
  started[2].on.live();
  started[2].on.events([[0, 'rename', 'x']]);
  expect(a.event).toHaveBeenLastCalledWith('rename', 'x');
  expect(a.missed).toHaveBeenCalledOnce();
});

it('keeps the helper that runs when the new one cannot start', () => {
  const { started, open, log, add, settle, goLive } = setup();
  const a = add('/a');
  goLive();
  const b = add('/b');
  settle();
  started[1].on.ended(new Error('no memory'));
  started[0].on.events([[0, 'rename', 'x']]);
  expect(a.event).toHaveBeenCalledOnce();
  expect(open()).toEqual(['/b']);
  expect(log).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(RESTART_MS);
  started[2].on.live();
  for (const watch of [a, b]) expect(watch.missed).not.toHaveBeenCalled();
});

it('ends its helper with the last watch', () => {
  const { started, add, settle, goLive } = setup();
  const a = add('/a');
  goLive();
  a.close();
  a.close();
  settle();
  expect(started[0].stop).toHaveBeenCalledOnce();
  expect(started).toHaveLength(1);
});

it('waits before it starts again also when its helper dies while the one before still ends', () => {
  const { started, add, settle, goLive } = setup();
  add('/a');
  goLive();
  add('/b');
  settle();
  started[1].on.live();
  started[1].on.ended(new Error('died'));
  started[0].on.ended();
  vi.advanceTimersByTime(RESTART_MS - 1);
  expect(started).toHaveLength(2);
  vi.advanceTimersByTime(1);
  expect(started).toHaveLength(3);
  expect(started[2].dirs).toEqual(['/a', '/b']);
});
