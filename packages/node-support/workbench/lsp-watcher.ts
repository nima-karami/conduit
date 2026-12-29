// Per-server-root recursive watch feeding workspace/didChangeWatchedFiles. Knows no language:
// the filter is compiled from the registry's watchGlobs by the caller. ProjectWatcher is not
// reused — it is single-root and reports no paths (spec §3.7).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { shouldIgnoreWatchPath } from '@conduit/workspace/watch-filter';
import { isBroadWatchRoot } from '@conduit/workspace/workbench/watch-scope';
import { type DirWatch, type WatchFn, watchDir } from '../watch-dir';
import { createServerFiles, type FilesFilter, type ReadDir } from './server-files';

/** LSP FileChangeType: Created 1 | Changed 2 | Deleted 3. */
export interface WatchedChange {
  path: string;
  type: 1 | 2 | 3;
}
export interface LspWatcherHandle {
  close(): void;
}

const COALESCE_MS = 200;
/** Changes in one message to the server. */
const PIECE = 1000;

const defaultStat = (p: string): Promise<boolean> =>
  fs.promises.stat(p).then(
    () => true,
    () => false,
  );

export function watchServerRoot(
  root: string,
  filter: FilesFilter & { isMarker: (rel: string) => boolean },
  onChanges: (c: WatchedChange[]) => void,
  onMarker: () => void,
  onGone: () => void,
  deps: {
    watch?: WatchFn;
    /** Tests only: which platform's watch semantics apply (see watchDir). */
    platform?: NodeJS.Platform;
    stat?: (p: string) => Promise<boolean>;
    readDir?: ReadDir;
    log?: (m: string) => void;
    homeDir?: string;
  } = {},
): LspWatcherHandle {
  const stat = deps.stat ?? defaultStat;
  const recursive = !isBroadWatchRoot(root, deps.homeDir ?? os.homedir());
  const files = createServerFiles(
    root,
    {
      matches: (rel) => !shouldIgnoreWatchPath(rel) && filter.matches(rel),
      skips: (rel) =>
        path.basename(rel) === '.git' || shouldIgnoreWatchPath(rel) || filter.skips(rel),
    },
    recursive,
    deps.readDir,
  );
  /** rel → whether its LAST event in this window was a 'rename'. */
  let pending = new Map<string, boolean>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let watcher: DirWatch | null = null;
  let closed = false;
  /** Batches are delivered in order, so the one flushed on a vanish lands after any in flight. */
  let delivered: Promise<void> = Promise.resolve();

  const deliver = async (batch: Map<string, boolean>) => {
    const changes: WatchedChange[] = [];
    let marker = false;
    for (const [rel, renamed] of batch) {
      const abs = path.join(root, rel);
      const exists = await stat(abs);
      files.note(rel, exists);
      changes.push({ path: abs, type: !exists ? 3 : renamed ? 1 : 2 });
      if (filter.isMarker(rel)) marker = true;
    }
    if (closed) return;
    if (changes.length > 0) onChanges(changes);
    if (marker) onMarker();
  };

  const flush = (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = null;
    const batch = pending;
    pending = new Map();
    // A failed delivery (a notify on a connection closed before the server's exit) costs only
    // its own batch; a rejected link would skip every later one and the `gone` behind them.
    delivered = delivered
      .then(() => deliver(batch))
      .catch((e) => deps.log?.(`lsp watch delivery failed on ${root}: ${e}`));
    return delivered;
  };

  let looking = false;
  let again = false;
  const look = async (first: Promise<void>) => {
    looking = true;
    await first;
    while (again && !closed) {
      again = false;
      try {
        const found = await files.lookBack(flush);
        if (closed) break;
        if (!found) deps.log?.(`lsp could not look through ${root} for missed changes`);
        const changes = (found ?? []).map(({ rel, type }) => ({
          path: path.join(root, rel),
          type,
        }));
        for (let i = 0; i < changes.length; i += PIECE) onChanges(changes.slice(i, i + PIECE));
        if (found?.some(({ rel }) => filter.isMarker(rel))) onMarker();
      } catch (e) {
        deps.log?.(`lsp watch delivery failed on ${root}: ${e}`);
      }
    }
    looking = false;
  };
  const lookBack = () => {
    again = true;
    if (!looking) void look(Promise.resolve());
  };

  const close = () => {
    closed = true;
    files.close();
    if (timer) clearTimeout(timer);
    timer = null;
    watcher?.close();
    watcher = null;
  };

  const gone = () => {
    if (closed) return;
    closed = true;
    files.close();
    onGone();
  };

  try {
    watcher = watchDir(
      root,
      {
        recursive,
        watch: deps.watch,
        platform: deps.platform,
        onSkip: (rel, err) => deps.log?.(`lsp skipped unreadable folder ${root}/${rel}: ${err}`),
      },
      (event, filename) => {
        // A change may have gone unseen: a Mac says so (see mac-watch.ts), and Windows when its buffer is full.
        if (filename === null) return lookBack();
        const rel = filename;
        if (!rel || shouldIgnoreWatchPath(rel) || !filter.matches(rel)) return;
        pending.set(rel, event === 'rename');
        if (!timer) timer = setTimeout(() => void flush(), COALESCE_MS);
      },
      (err) => {
        deps.log?.(
          err ? `lsp watch error on ${root}: ${err}` : `lsp watched root vanished: ${root}`,
        );
        watcher = null;
        // The root's entries — a root marker among them — are reported just before the root.
        void flush().then(gone);
      },
    );
    void look(files.start());
  } catch (e) {
    deps.log?.(`lsp failed to watch ${root}: ${e}`);
    void Promise.resolve().then(gone);
  }
  return { close };
}
