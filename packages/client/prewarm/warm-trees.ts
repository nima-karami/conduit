import {
  type ReadTreeRequest,
  type ReadTreeResult,
  TREE_FIRST_MAX,
} from '@conduit/workspace/contracts/read-tree';
import { folderKey } from '@conduit/workspace/folder-key';
import { joinPath } from '../files/file-tree';
import type { TreeStore } from './tree-store';

// What a tree still needs, for one queue to ask: see docs/specs/2026-12-26-session-prewarm.md §2 and §5.4.

const KB = 1024;
export const TREE_BYTES = { full: 2048 * KB, phone: 512 * KB };
/** About 2,000 entries: what is below a folder that the budget left out (§2.2). */
const BELOW_BYTES = 96 * KB;
const SETTLE_MS = 250;
/** An agent that never stops writing must not keep its new files out of the tree. */
const SETTLE_MAX_MS = 700;
const LOST_MS = 2000;
const LOST_MAX_MS = 10_000;

interface Since {
  first: number;
  last: number;
}
const again = (before: Since | null, now: number): Since => ({
  first: before?.first ?? now,
  last: now,
});
const dueAt = ({ first, last }: Since, quiet: number, most: number) =>
  Math.min(last + quiet, first + most);

/** One request, and what to do with its answer. `answer` gets null when none came. */
export interface WarmRequest {
  request: ReadTreeRequest;
  answer(result: ReadTreeResult | null): void;
}
export interface WarmTreesDeps {
  trees: TreeStore;
  projectBytes: number;
  /** A folder that no part can hold is read as a click does. */
  readDir(dir: string): void;
}

/** One project on screen. */
export function createWarmTree(d: WarmTreesDeps, root: string) {
  const release = d.trees.hold(root);
  let walk: 'due' | 'done' | { id: string } = 'due';
  let answered = false;
  /** No answer came. The machine was away, or not there yet. */
  let failed = false;
  let changed: Since | null = null;
  let lost: Since | null = null;
  const dirty = new Set<string>();
  const below = new Set<string>();

  const inside = (rel: string) => (rel ? joinPath(root, rel) : root);
  const under = (base: string, folders: [string, string][]) =>
    folders.map(([rel, text]): [string, string] => [
      base && rel ? `${base}/${rel}` : base || rel,
      text,
    ]);

  /** No part can hold these. Returns the open ones, which keep what they show. */
  function forget(left: string[]): string[] {
    const open = new Set(['', ...d.trees.open(root)]);
    for (const rel of left) if (!open.has(rel)) d.trees.set(root, inside(rel), null);
    return left.filter((rel) => open.has(rel));
  }
  function reread(now: number): WarmRequest {
    const asked = d.trees.now();
    const first = [...dirty].slice(0, TREE_FIRST_MAX);
    for (const rel of first) dirty.delete(rel);
    if (!dirty.size) changed = null;
    function answer(result: ReadTreeResult | null) {
      if (!result?.ok) return;
      for (const rel of d.trees.fill(root, result.folders, asked)) {
        dirty.add(rel);
        changed = again(changed, now);
      }
      for (const rel of forget(result.left)) d.readDir(inside(rel));
      if (result.walk) more.push({ request: { path: root, walk: result.walk }, answer });
    }
    return { request: { path: root, maxBytes: d.projectBytes, first, only: true }, answer };
  }
  /** The rest of an answer that took more than one part. */
  const more: WarmRequest[] = [];

  function goOn(openFile: string | undefined): WarmRequest {
    const request: ReadTreeRequest =
      typeof walk === 'object'
        ? { path: root, walk: walk.id }
        : { path: root, maxBytes: d.projectBytes, first: firstOf(openFile) };
    if (walk === 'due') {
      lost = null;
      d.trees.walkBegins(root);
    }
    return {
      request,
      answer(result) {
        if (result?.ok) {
          answered = true;
          d.trees.fill(root, result.folders);
          forget(result.left);
        }
        failed = result === null;
        walk = result?.ok && result.walk ? { id: result.walk } : 'done';
        if (walk === 'done') d.trees.walkEnds(root, result?.ok === true);
      },
    };
  }
  /** Open folders, and those on the way to the open file. */
  function firstOf(openFile: string | undefined): string[] {
    const first = new Set(d.trees.open(root));
    const base = joinPath(root, '');
    if (openFile?.startsWith(base)) {
      const parts = openFile.slice(base.length).split('/').slice(0, -1);
      if (parts.length) first.add(parts.join('/'));
    }
    return [...first].slice(0, TREE_FIRST_MAX);
  }
  function goBelow(rel: string): WarmRequest {
    const answer = (result: ReadTreeResult | null) => {
      if (!result?.ok) return;
      d.trees.fill(root, under(rel, result.folders));
      if (result.walk) more.push({ request: { path: inside(rel), walk: result.walk }, answer });
    };
    return { request: { path: inside(rel), maxBytes: BELOW_BYTES }, answer };
  }

  return {
    root,
    /** What a person can see is read again first. Null when nothing is due yet. */
    current(now: number): WarmRequest | null {
      const part = more.shift();
      if (part) return part;
      return changed && now >= dueAt(changed, SETTLE_MS, SETTLE_MAX_MS) ? reread(now) : null;
    },
    next(now: number, openFile?: string): WarmRequest | null {
      if (lost && walk === 'done' && now >= dueAt(lost, LOST_MS, LOST_MAX_MS)) walk = 'due';
      if (!d.trees.hasRoom()) return null;
      if (walk !== 'done') return goOn(openFile);
      for (const rel of below) {
        below.delete(rel);
        if (d.trees.hasUnknown(root, rel)) return goBelow(rel);
      }
      return null;
    },
    /** Its tree is there, so this machine can read ahead. */
    ready: () => answered && walk === 'done',
    /** When to look again although nothing happens, or null. */
    wakeAt(): number | null {
      const times = [
        changed && dueAt(changed, SETTLE_MS, SETTLE_MAX_MS),
        lost && dueAt(lost, LOST_MS, LOST_MAX_MS),
      ].filter((at) => at !== null);
      return times.length ? Math.min(...times) : null;
    },
    /** `dirs`: the folders whose lists changed; without them the watch lost track. */
    changed(now: number, folders: readonly string[], dirs: readonly string[] | undefined) {
      if (!dirs) {
        const key = folderKey(root);
        if (folders.some((folder) => folderKey(folder) === key)) lost = again(lost, now);
        return;
      }
      for (const dir of dirs) {
        const rel = d.trees.known(root, dir);
        if (rel === null) continue;
        dirty.add(rel);
        changed = again(changed, now);
      }
    },
    /** The machine is connected, maybe not for the first time: nothing said what changed meanwhile. */
    back(now: number) {
      if (failed) walk = 'due';
      else if (answered) lost = again(lost, now);
      failed = false;
    },
    unknown(rel: string) {
      below.add(rel);
    },
    release,
  };
}
export type WarmTree = ReturnType<typeof createWarmTree>;
