import { stat } from 'node:fs/promises';
import path from 'node:path';
import {
  type ReadTreeRequest,
  type ReadTreeResult,
  TREE_PART_BYTES,
} from '@conduit/workspace/contracts/read-tree';
import type { ListedDir } from '@conduit/workspace/file-service';
import { folderCost, folderText } from '@conduit/workspace/tree-text';
import type { Reach } from '../reach';

// See docs/specs/2026-12-26-session-prewarm.md §3 and §4.

const MAX_ENTRIES = 1000;
/** A part is answered after this long, however little is in it, and the walk goes on in the next one. */
const PART_MS = 2000;
/** One level that takes longer is stuck, as on a network folder that went away. */
const STUCK_MS = 10_000;
/** Disk reads at once: a walk must leave room for what a person opens. */
const READERS = 16;
/** Folders in one ignore check. Level by level is what keeps this small; one very wide level is cut. */
const CHUNK = 512;

export interface TreeWalkDeps {
  list(folder: string): Promise<ListedDir | null>;
  /** Of these paths below `base`, the ones git ignores. Null when git gave no answer. */
  ignored(base: string, below: string[]): Promise<ReadonlySet<string> | null>;
  /** The nearest folder from `rel` up to `root` that holds a repository; `root` itself when none does. */
  repoOf(root: string, rel: string): Promise<string>;
  partMs?: number;
  stuckMs?: number;
}
interface TreeWalk {
  /** Null when it could not go on. */
  next(
    reach: Reach,
  ): Promise<Omit<Extract<ReadTreeResult, { ok: true }>, 'walk'> & { more: boolean }>;
}
interface Folder {
  rel: string;
  /** The nearest folder above that holds a repository. Git answers for no other one's files. */
  repo: string;
}
const join = (rel: string, name: string) => (rel ? `${rel}/${name}` : name);

async function inTime<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, ms, null);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export async function repoOf(root: string, rel: string): Promise<string> {
  for (const at of chain(rel).reverse())
    if (await stat(path.join(root, at, '.git')).catch(() => null)) return at;
  return '';
}

/** A folder and those above it, from the top down. */
function chain(rel: string): string[] {
  const parts = rel.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

function walkTree(
  d: TreeWalkDeps,
  root: string,
  ask: { maxBytes: number; first?: string[]; only?: true },
): TreeWalk {
  const first = ask.first ?? [];
  const wanted = new Set(ask.only ? first : first.flatMap(chain));
  /** Before anything else: the `first` ones, and what leads to them. */
  let soon: Folder[] = ask.only ? [] : [{ rel: '', repo: '' }];
  /** The rest by depth, so that a project too large is cut at its deepest folders. */
  const depths: Folder[][] = [];
  function atDepth(depth: number): Folder[] {
    while (depths.length <= depth) depths.push([]);
    return depths[depth];
  }
  let ready: { folder: [string, string]; size: number }[] = [];
  let left: string[] = [];
  let bytes = 0;

  async function read(folders: Folder[], reach: Reach) {
    const found: { at: Folder; dir: ListedDir | null }[] = [];
    let turn = 0;
    await Promise.all(
      Array.from({ length: Math.min(READERS, folders.length) }, async () => {
        for (let i = turn++; i < folders.length; i = turn++) {
          const folder = path.join(root, folders[i].rel);
          const dir = await reach.reads(folder, d.list);
          const entries = dir?.entries.filter((e) => reach.lists(path.join(folder, e.name)));
          found[i] = { at: folders[i], dir: dir && entries ? { ...dir, entries } : null };
        }
      }),
    );
    const listed = found.flatMap(({ at, dir }) => {
      if (dir && dir.entries.length <= MAX_ENTRIES)
        return [{ rel: at.rel, repo: dir.isRepo ? at.rel : at.repo, entries: dir.entries }];
      left.push(at.rel);
      return [];
    });
    for (const [repo, dirs] of Map.groupBy(listed, (dir) => dir.repo)) {
      const below = (rel: string, name: string) =>
        join(repo ? rel.slice(repo.length + 1) : rel, name);
      const names = dirs.flatMap(({ rel, entries }) => entries.map((e) => below(rel, e.name)));
      if (!names.length) continue;
      const ignored = await d.ignored(path.join(root, repo), names);
      if (!ignored) return null;
      for (const { rel, entries } of dirs)
        for (const entry of entries) if (ignored.has(below(rel, entry.name))) entry.ignored = true;
    }
    return listed;
  }

  /** False when there is nothing left to do. */
  async function step(reach: Reach): Promise<boolean> {
    const queue = soon.length ? soon : depths.find((folders) => folders.length > 0);
    if (!queue) return false;
    const now = queue.splice(0, CHUNK);
    const listed = await inTime(read(now, reach), d.stuckMs ?? STUCK_MS);
    if (!listed) return false;
    for (const { rel, repo, entries } of listed) {
      const text = folderText(entries);
      const size = Buffer.byteLength(JSON.stringify([rel, text])) + 1;
      if (size > TREE_PART_BYTES) {
        left.push(rel);
        continue;
      }
      bytes += folderCost(rel, text);
      if (bytes > ask.maxBytes) return false;
      ready.push({ folder: [rel, text], size });
      if (ask.only) continue;
      for (const { name, kind, ignored } of entries) {
        if (kind !== 'dir' || ignored) continue;
        const below = { rel: join(rel, name), repo };
        if (wanted.has(below.rel)) soon.push(below);
        else atDepth(below.rel.split('/').length).push(below);
      }
    }
    return true;
  }

  let more = true;
  let started = false;
  return {
    async next(reach) {
      if (ask.only && !started)
        soon = await Promise.all(
          first.map(async (rel) => ({ rel, repo: await d.repoOf(root, rel) })),
        );
      started = true;
      let size = ready.reduce((sum, one) => sum + one.size, 0);
      const until = performance.now() + (d.partMs ?? PART_MS);
      while (more && size < TREE_PART_BYTES && performance.now() < until) {
        const before = ready.length;
        more = await step(reach);
        for (const one of ready.slice(before)) size += one.size;
      }
      let took = 0;
      for (let used = 0; took < ready.length; took++) {
        used += ready[took].size;
        if (used > TREE_PART_BYTES) break;
      }
      const folders = ready.slice(0, took).map(({ folder }) => folder);
      ready = ready.slice(took);
      const unread = left;
      left = [];
      return { ok: true, folders, left: unread, more: more || ready.length > 0 };
    },
  };
}

const IDLE_MS = 30_000;
/** One window warms one project at a time. The rest is what it left behind. */
const WALKS = 4;

/** One client's walks. Each part is asked for, and access is asked about again for each. */
export function createTreeWalks(d: TreeWalkDeps) {
  const walks = new Map<
    string,
    { root: string; walk: TreeWalk; idle: ReturnType<typeof setTimeout> }
  >();
  let last = 0;
  let closed = false;
  function end(id: string) {
    clearTimeout(walks.get(id)?.idle);
    walks.delete(id);
  }
  return {
    async read(ask: ReadTreeRequest, reach: Reach): Promise<ReadTreeResult> {
      let walk: TreeWalk;
      if ('walk' in ask) {
        const known = walks.get(ask.walk);
        end(ask.walk);
        if (known?.root !== ask.path) return { ok: false, error: 'This list has ended.' };
        walk = known.walk;
      } else walk = walkTree(d, ask.path, ask);
      const { more, ...part } = await walk.next(reach);
      if (!more || closed) return part;
      const id = String(++last);
      const idle = setTimeout(end, IDLE_MS, id);
      walks.set(id, { root: ask.path, walk, idle });
      for (const old of walks.keys()) if (walks.size > WALKS) end(old);
      return { ...part, walk: id };
    },
    close() {
      closed = true;
      for (const id of [...walks.keys()]) end(id);
    },
  };
}
