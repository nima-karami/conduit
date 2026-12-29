import * as path from 'node:path';

export interface Place {
  dir: string;
  recursive: boolean;
}
export type PlaceEvent = [place: number, event: string, filename: string | null];
/** Watches all places it was started with, until it is told to end. */
export interface Helper {
  /** Tells what it has seen up to now, then ends. */
  finish(): void;
  stop(): void;
}
export interface HelperEvents {
  /** With the real path of each place, which only a helper may look up: a slow disk holds up its thread. */
  live(reals: readonly string[]): void;
  events(batch: PlaceEvent[]): void;
  /** This place can't be watched (any more). The others still are. */
  failed(place: number, error: NodeJS.ErrnoException): void;
  ended(error?: Error): void;
}
export type StartHelper = (places: readonly Place[], on: HelperEvents) => Helper;

/** Watches one place in this thread, from the moment it returns. `failed` says that it no longer does. */
export type Bridge = (
  place: Place,
  event: (event: string, filename: string | null) => void,
  failed: () => void,
) => { close(): void };

export interface PlaceListener {
  event(event: string, filename: string | null): void;
  gone(error?: Error): void;
  /** A change may have gone unseen: whoever knows this folder has to read it again. */
  missed(): void;
}

interface Watcher extends Place, PlaceListener {
  key: string;
  bridge?: { close(): void; turn: number; torn: boolean };
  /** It saw this one only through a place around it, as far as the names of the two tell. */
  borrowed?: Run;
}
interface Run {
  places: readonly Place[];
  keys: Set<string>;
  reals: readonly string[];
  helper?: Helper;
}

/** Starts and stops that come together make one change. */
export const SETTLE_MS = 10;
export const RESTART_MS = 2000;
/** Longer than the system holds a change back (libuv asks for 50 ms). */
export const DRAIN_MS = 250;

const keyOf = ({ dir, recursive }: Place) => `${recursive ? 'tree' : 'folder'}:${dir}`;

/** The name inside `inner` of what `outer` reports as `name`, or undefined if `inner` would not report it. */
function nameWithin(outer: Place, inner: Place, name: string | null): string | null | undefined {
  if (name === null) return null;
  const rel = path.relative(inner.dir, path.join(outer.dir, name));
  if (!rel || rel.split(path.sep)[0] === '..' || path.isAbsolute(rel)) return undefined;
  return inner.recursive || !rel.includes(path.sep) ? rel : undefined;
}
const contains = (outer: Place, inner: Place) =>
  outer.recursive && inner.dir.startsWith(outer.dir.endsWith('/') ? outer.dir : `${outer.dir}/`);

/**
 * One helper watches every place. Another set of places is a new helper, and the one before ends only
 * once the new one is live, so no change falls between them. Until a helper has a new place, a bridge
 * watches it. While two of them see a place, a change is told twice.
 */
export function createSharedWatches(
  start: StartHelper,
  open: Bridge,
  helperDied: (error?: Error) => void,
) {
  const watchers = new Set<Watcher>();
  let current: Run | undefined;
  let next: Run | undefined;
  let finishing: Run | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closing: ReturnType<typeof setTimeout> | undefined;
  let retired: { close(): void }[] = [];
  /** The helper has them now, but their bridge can still hold a change from before. */
  const handedOver = new Set<Watcher>();
  /** A helper died and none has been live since, so the next one waits. */
  let troubled = false;
  let turn = 0;

  const covers = (run: Run | undefined, watcher: Watcher) =>
    !!run &&
    (run.keys.has(watcher.key) ||
      run.places.some((place) => run.keys.has(keyOf(place)) && contains(place, watcher)));

  /** A watch tells nothing of what lies behind a link inside its folder. */
  function behindLink(run: Run, watcher: Watcher) {
    const { borrowed } = watcher;
    const index = run.places.findIndex((place) => keyOf(place) === watcher.key);
    if (!borrowed || index < 0) return false;
    return !borrowed.places.some(
      (place, i) =>
        contains(place, watcher) &&
        path.join(borrowed.reals[i], path.relative(place.dir, watcher.dir)) === run.reals[index],
    );
  }

  /** The bridges share one stream, which one more of them starts anew (see mac-watch.ts). */
  function bridge(watcher: Watcher) {
    if (watcher.bridge) return;
    // Nobody can have read a folder in the turn that asked for its watch.
    for (const { bridge } of watchers) if (bridge && bridge.turn !== turn) bridge.torn = true;
    const opened = { close() {}, turn, torn: false };
    watcher.bridge = opened;
    try {
      const watch = open(
        watcher,
        (event, filename) => {
          if (watchers.has(watcher)) watcher.event(event, filename);
        },
        () => {
          opened.torn = true;
        },
      );
      opened.close = () => watch.close();
    } catch {
      // The helper finds the same and tells why.
      opened.torn = true;
    }
    const torn = [...handedOver];
    handedOver.clear();
    for (const before of torn) if (watchers.has(before)) before.missed();
    const now = turn;
    setImmediate(() => {
      if (turn === now) turn++;
    });
  }

  function retire(watcher: Watcher) {
    if (watcher.bridge) {
      retired.push(watcher.bridge);
      handedOver.add(watcher);
    }
    watcher.bridge = undefined;
    if (!retired.length) return;
    clearTimeout(closing);
    // Closing one tears the others, so it waits for the last. What came in while this thread was
    // busy is told before `setImmediate`.
    closing = setTimeout(() => {
      setImmediate(() => {
        handedOver.clear();
        if ([...watchers].some((w) => w.bridge)) return;
        for (const bridge of retired) bridge.close();
        retired = [];
      });
    }, DRAIN_MS);
    closing.unref();
  }

  function change() {
    // Two helpers at most: the end of this change looks again.
    if (timer || next || finishing) return;
    const wanted = new Set([...watchers].map((watcher) => watcher.key));
    const had = current?.keys ?? new Set();
    if (wanted.size === had.size && [...wanted].every((key) => had.has(key))) return;
    timer = setTimeout(replace, troubled ? RESTART_MS : SETTLE_MS);
    timer.unref();
  }

  function replace() {
    timer = undefined;
    const places = new Map(
      [...watchers].map((w) => [w.key, { dir: w.dir, recursive: w.recursive }]),
    );
    if (!places.size) {
      current?.helper?.stop();
      current = undefined;
      return;
    }
    const run: Run = { places: [...places.values()], keys: new Set(places.keys()), reals: [] };
    next = run;
    try {
      run.helper = start(run.places, {
        live: (reals) => becameLive(run, reals),
        events: (batch) => deliver(run, batch),
        failed: (place, error) => fail(run, run.places[place], error),
        ended: (error) => ended(run, error),
      });
    } catch (error) {
      ended(run, error instanceof Error ? error : undefined);
    }
  }

  function becameLive(run: Run, reals: readonly string[]) {
    if (run !== next) return;
    run.reals = reals;
    next = undefined;
    finishing = current;
    current = run;
    troubled = false;
    for (const watcher of [...watchers]) {
      if (!covers(run, watcher)) {
        // Asked for while this helper started. The one before it, which still runs, may have covered it.
        bridge(watcher);
        continue;
      }
      const unseen = watcher.bridge?.torn || behindLink(run, watcher);
      retire(watcher);
      watcher.borrowed = run.keys.has(watcher.key) ? undefined : run;
      if (unseen && watchers.has(watcher)) watcher.missed();
    }
    finishing?.helper?.finish();
    change();
  }

  function deliver(run: Run, batch: PlaceEvent[]) {
    if (run !== current && run !== next && run !== finishing) return;
    for (const [index, event, filename] of batch) {
      const place = run.places[index];
      const key = keyOf(place);
      for (const watcher of [...watchers]) {
        if (watcher.key === key) watcher.event(event, filename);
        else if (!run.keys.has(watcher.key) && contains(place, watcher)) {
          const name = nameWithin(place, watcher, filename);
          if (name !== undefined) watcher.event(event, name);
        }
      }
    }
  }

  function fail(run: Run, place: Place, error: NodeJS.ErrnoException) {
    const key = keyOf(place);
    run.keys.delete(key);
    // The helper after it says the same if the folder is gone.
    if (run === finishing) return;
    for (const watcher of [...watchers]) {
      if (watcher.key !== key) continue;
      remove(watcher);
      watcher.gone(error.code === 'ENOENT' ? undefined : error);
    }
    change();
  }

  function ended(run: Run, error?: Error) {
    if (run === finishing) {
      finishing = undefined;
      change();
      return;
    }
    if (run !== current && run !== next) return;
    if (!troubled) helperDied(error);
    troubled = true;
    if (run === next) next = undefined;
    else {
      current = undefined;
      for (const watcher of [...watchers]) {
        if (watcher.bridge) continue;
        bridge(watcher);
        watcher.missed();
      }
    }
    change();
  }

  function remove(watcher: Watcher) {
    if (!watchers.delete(watcher)) return false;
    retire(watcher);
    return true;
  }

  return {
    /** From here on every change is told, or that one was missed. */
    add(place: Place, listener: PlaceListener): { close(): void } {
      const watcher: Watcher = { ...place, ...listener, key: keyOf(place) };
      if (!covers(current, watcher)) bridge(watcher);
      else if (!current?.keys.has(watcher.key)) watcher.borrowed = current;
      watchers.add(watcher);
      change();
      return {
        close() {
          if (remove(watcher)) change();
        },
      };
    },
  };
}
