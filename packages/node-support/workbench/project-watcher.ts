import * as os from 'node:os';
import { type DirWatch, type WatchFn, watchDir } from '@conduit/node-support/watch-dir';
import { folderKey } from '@conduit/workspace/folder-key';
import { isAncestorOf } from '@conduit/workspace/owning-session';
import { shouldIgnoreWatchPath } from '@conduit/workspace/watch-filter';
import {
  isBroadRootDotfileEvent,
  isBroadWatchRoot,
} from '@conduit/workspace/workbench/watch-scope';

export interface FsFire {
  root: string;
  folders: string[];
  /** The folders whose own lists changed. Absent when that isn't known: read them all again. */
  dirs?: string[];
}
/** Beyond this one new listing costs less than so many paths. See spec 2026-12-26-session-prewarm §5.4. */
const DIRS_MAX = 200;

/**
 * Live, debounced watch over the active session's folders (and their `.git`), so the Changes
 * list, file-tree, and git decorations refresh the moment something changes on disk — instead
 * of only when the window regains focus. Noise (node_modules, .git/objects, locks, build dirs) is
 * dropped via shouldIgnoreWatchPath so a dependency install or git's own churn doesn't spam
 * refreshes.
 *
 * A trailing throttle emits ONE fire per `debounceMs` window naming every touched folder
 * (mf-model spec §2.6, B3); a folder nested in another shares its ancestor's recursive watch.
 * A home directory or filesystem root is watched top-level only and never that ancestor
 * (see isBroadWatchRoot), so a project inside home keeps a recursive watch of its own.
 */
export class ProjectWatcher {
  private folders: string[] = [];
  private keys: string[] = [];
  private readonly watches = new Map<string, DirWatch>();
  private readonly homeDir: string;
  // Roots whose watch failed or vanished, until one opens again: an unwatchable root is retried
  // on every setFolders, and re-marking its repos each time re-ran their git on every switch.
  private readonly lostKeys = new Set<string>();
  // Folder indexes, never paths, so a 10k-event burst costs nothing to hold (L12 S4).
  private touched = new Set<number>();
  private dirs: Set<string> | null = new Set();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly debounceMs: number;
  private readonly log?: (m: string) => void;
  private readonly onSuspect?: (folders: string[]) => void;
  private readonly watchFn?: WatchFn;
  private readonly onPath?: (absKey: string) => void;
  private readonly onLost?: (folders: readonly string[]) => void;
  private readonly onReady?: (root: string, unread: readonly string[]) => void;
  private readonly onLive?: (roots: readonly string[]) => void;
  private readonly onWatchLimit?: () => void;
  private readonly platform?: NodeJS.Platform;

  constructor(
    private readonly onFire: (fire: FsFire) => void,
    opts: {
      debounceMs?: number;
      log?: (m: string) => void;
      onSuspect?: (folders: string[]) => void;
      watch?: WatchFn;
      onPath?: (absKey: string) => void;
      onLost?: (folders: readonly string[]) => void;
      /** All of this root is watched from here on. `unread`: folders that can have changed before that. */
      onReady?: (root: string, unread: readonly string[]) => void;
      onLive?: (roots: readonly string[]) => void;
      /** The inotify/fd limit was hit: some folders are no longer watched (the rest still are). */
      onWatchLimit?: () => void;
      /** Tests only: which platform's watch semantics apply (see watchDir). */
      platform?: NodeJS.Platform;
      homeDir?: string;
    } = {},
  ) {
    this.debounceMs = opts.debounceMs ?? 300;
    this.log = opts.log;
    this.onSuspect = opts.onSuspect;
    this.watchFn = opts.watch;
    this.onPath = opts.onPath;
    this.onLost = opts.onLost;
    this.onReady = opts.onReady;
    this.onLive = opts.onLive;
    this.onWatchLimit = opts.onWatchLimit;
    this.platform = opts.platform;
    this.homeDir = opts.homeDir ?? os.homedir();
  }

  setFolders(folders: readonly string[]): void {
    const nextFolders: string[] = [];
    const nextKeys: string[] = [];
    for (const f of folders) {
      const k = folderKey(f);
      if (!f || nextKeys.includes(k)) continue;
      nextFolders.push(f);
      nextKeys.push(k);
    }
    const touchedKeys = [...this.touched].map((i) => this.keys[i]);
    this.folders = nextFolders;
    this.keys = nextKeys;
    this.touched = new Set(touchedKeys.map((k) => nextKeys.indexOf(k)).filter((i) => i >= 0));

    const roots = nextKeys.filter(
      (k) => !nextKeys.some((o) => o !== k && !this.isBroad(o) && isAncestorOf(o, k)),
    );
    for (const [k, watcher] of this.watches) {
      if (!roots.includes(k)) this.close(k, watcher);
    }
    // A root that leaves the set and comes back is a new request, so its failure is news again.
    for (const k of this.lostKeys) if (!roots.includes(k)) this.lostKeys.delete(k);
    for (const k of roots) {
      if (!this.watches.has(k)) this.open(k, nextFolders[nextKeys.indexOf(k)]);
    }
    this.live();
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const [k, watcher] of this.watches) this.close(k, watcher);
    this.folders = [];
    this.keys = [];
    this.touched.clear();
    this.dirs = new Set();
    this.live();
  }

  /** Coverage for the repo tracker: a top-level watch sees none of a repo below it. */
  private live(): void {
    this.onLive?.([...this.watches.keys()].filter((k) => !this.isBroad(k)));
  }

  private isBroad(key: string): boolean {
    return isBroadWatchRoot(key, this.homeDir);
  }

  private open(key: string, dir: string): void {
    let opening = true;
    try {
      const watch = watchDir(
        dir,
        {
          recursive: !this.isBroad(key),
          watch: this.watchFn,
          platform: this.platform,
          // Partial coverage is kept: the folder's other directories stay live (see watchDir).
          onLimit: (err) => {
            this.log?.(`watch limit reached under ${dir}: ${err}`);
            this.onWatchLimit?.();
          },
          onSkip: (rel, err) => this.log?.(`skipped unreadable folder ${dir}/${rel}: ${err}`),
          // A folder that took a while to watch can have changed meanwhile, without an event.
          onReady: () => {
            const unread = opening ? [] : this.foldersUnder(key);
            this.onReady?.(
              key,
              unread.map((i) => this.folders[i]),
            );
            if (unread.length) this.listAgain(unread);
          },
        },
        (event, filename) => this.onEvent(key, filename ?? '', event),
        (err) => {
          this.log?.(err ? `watch error on ${dir}: ${err}` : `watched folder vanished: ${dir}`);
          this.watches.delete(key);
          this.lost(key);
          this.live();
        },
      );
      opening = false;
      this.watches.set(key, watch);
      this.lostKeys.delete(key);
    } catch (e) {
      // Recursive watch can fail (e.g. an unsupported FS); degrade to focus-only refresh.
      if (this.lostKeys.has(key)) return;
      this.log?.(`failed to watch ${dir}: ${e}`);
      this.lost(key);
    }
  }

  private missed(key: string): void {
    const hit = this.foldersUnder(key);
    this.onLost?.(hit.map((i) => this.folders[i]));
    this.listAgain(hit);
  }

  private listAgain(folders: number[]): void {
    this.dirs = null;
    this.mark(folders);
  }

  private lost(key: string): void {
    this.lostKeys.add(key);
    this.dirs = null;
    const lost = this.foldersUnder(key).map((i) => this.folders[i]);
    this.onSuspect?.(lost);
    this.onLost?.(lost);
  }

  private close(key: string, watch: DirWatch): void {
    this.watches.delete(key);
    watch.close();
  }

  /** The folders whose events this watch is the one to deliver. */
  private foldersUnder(watchKey: string): number[] {
    const covers = this.isBroad(watchKey)
      ? (k: string) => k === watchKey
      : (k: string) => isAncestorOf(watchKey, k);
    return this.keys.flatMap((k, i) => (covers(k) ? [i] : []));
  }

  private onEvent(watchKey: string, filename: string, event: string): void {
    // Agents' dotfile churn in home re-walked home on every write (CON-5).
    if (this.isBroad(watchKey) && isBroadRootDotfileEvent(filename)) return;
    if (!filename) {
      const hit = this.foldersUnder(watchKey);
      this.onSuspect?.(hit.map((i) => this.folders[i]));
      this.missed(watchKey);
      return;
    }
    const segs = filename.split(/[\\/]/).filter(Boolean);
    const absKey = folderKey(`${watchKey}/${segs.join('/')}`);
    const hit = this.keys.flatMap((k, i) => (isAncestorOf(k, absKey) ? [i] : []));
    if (hit.length === 0) return;
    const deepest = hit.reduce((a, b) => (this.keys[b].length > this.keys[a].length ? b : a));
    // Sliced by segment count rather than by the case-folded key, so the filter sees the
    // user's spelling.
    const depth = this.keys[deepest].split('/').length - watchKey.split('/').length;
    const below = segs.slice(depth);
    this.listed(this.folders[deepest], below, event);
    if (shouldIgnoreWatchPath(below.join('/'))) return;
    this.onPath?.(absKey);
    this.mark(hit);
  }

  private listed(folder: string, below: readonly string[], event: string): void {
    const name = below.at(-1);
    // What it says decides how every folder below it is drawn.
    if (name === '.gitignore') this.dirs = null;
    // A deleted folder says so in its own name on some systems, which leaves `below` empty.
    if (!this.dirs || event !== 'rename' || !name || below.includes('.git')) return;
    const parent = below.slice(0, -1);
    // The folder that holds an ignored one still shows it, and is read with the next change.
    if (shouldIgnoreWatchPath(parent.join('/'))) return;
    this.dirs.add([folder.replace(/[\\/]+$/, ''), ...parent].join('/'));
    if (this.dirs.size > DIRS_MAX) this.dirs = null;
  }

  private mark(indexes: number[]): void {
    if (indexes.length === 0) return;
    for (const i of indexes) this.touched.add(i);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const folders = [...this.touched].sort((a, b) => a - b).map((i) => this.folders[i]);
      this.touched.clear();
      const dirs = this.dirs && [...this.dirs];
      this.dirs = new Set();
      if (folders.length > 0) this.onFire({ root: folders[0], folders, ...(dirs && { dirs }) });
    }, this.debounceMs);
  }
}
