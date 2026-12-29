import type { DirEntryDTO } from '@conduit/workspace/protocol';
import { folderCost, folderEntries, folderText, listsFolder } from '@conduit/workspace/tree-text';
import { LRUCache } from 'lru-cache';
import { joinPath, type TreeNode } from '../files/file-tree';
import { folderReads } from '../host/file-reads';

// The project trees this window keeps: see docs/specs/2026-12-26-session-prewarm.md §5.

const MB = 1024 * 1024;
export const TREES_BYTES = { full: 24 * MB, phone: 6 * MB };
const KEPT_MS = 60 * 60_000;
const NONE: TreeNode[] = [];

interface Tree {
  root: string;
  /** By path inside the project. A folder that isn't here is unknown, which is not the same as empty. */
  folders: Map<string, string>;
  expanded: Set<string>;
  bytes: number;
  nodes: TreeNode[] | null;
  /** While a walk runs: what was read since it began, which its own older answer must not replace. */
  since: Set<string> | null;
  /** When each folder was last read on its own, by `now()`. */
  readAt: Map<string, number>;
  /** When what a walk found of a folder that changed was asked for. */
  filledAt: Map<string, number>;
}
/** A folder of a project, by its path inside it, below which something may be unknown. */
type Unknown = (root: string, rel: string) => void;
const parentOf = (rel: string) => rel.slice(0, Math.max(0, rel.lastIndexOf('/')));
const isWalked = (name: string) => (e: DirEntryDTO) =>
  e.name === name && e.kind === 'dir' && !e.ignored;
const nameOf = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1);

export function createTreeStore(budget: number = TREES_BYTES.full) {
  const held = new Map<string, { tree: Tree; holds: number }>();
  // What isn't on screen. `lru-cache` can't protect an entry, so the held ones are outside it.
  const rest = new LRUCache<string, Tree>({
    maxSize: budget,
    sizeCalculation: (tree) => tree.bytes,
    ttl: KEPT_MS,
    ttlAutopurge: true,
    perf: { now: () => Date.now() },
  });
  const listeners = new Map<string, Set<() => void>>();
  const unknowns = new Set<Unknown>();
  let listed: ReadonlySet<string> | null = null;
  let heldBytes = 0;

  const find = (root: string) => held.get(root)?.tree ?? rest.peek(root);
  function told(tree: Tree) {
    tree.nodes = null;
    for (const cb of listeners.get(tree.root) ?? []) cb();
  }
  const cost = (rel: string, text: string | undefined) =>
    text === undefined ? 0 : folderCost(rel, text);
  function count(tree: Tree, bytes: number) {
    tree.bytes += bytes;
    heldBytes += bytes;
  }
  function fit() {
    while (rest.size > 0 && rest.calculatedSize + heldBytes > budget) rest.pop();
  }
  /** The path inside the project, or null for a folder of another one. */
  function inside(tree: Tree, dir: string): string | null {
    if (dir === tree.root) return '';
    const base = joinPath(tree.root, '');
    return dir.startsWith(base) ? dir.slice(base.length) : null;
  }
  function isShown(tree: Tree, rel: string): boolean {
    for (let at = rel; at !== ''; at = parentOf(at)) if (!tree.expanded.has(at)) return false;
    return true;
  }
  const isListed = (tree: Tree, rel: string) =>
    listsFolder(tree.folders.get(parentOf(rel)) ?? '', nameOf(rel));
  function drop(tree: Tree, gone: (rel: string) => boolean) {
    for (const [rel, text] of tree.folders)
      if (gone(rel)) {
        tree.folders.delete(rel);
        tree.readAt.delete(rel);
        tree.filledAt.delete(rel);
        count(tree, -folderCost(rel, text));
      }
    for (const rel of tree.expanded) if (gone(rel)) tree.expanded.delete(rel);
  }
  /** `added`: gets the folders that a list which was already known now has as well. */
  function put(tree: Tree, rel: string, text: string | null, added?: string[]): boolean {
    const before = tree.folders.get(rel);
    if (text === null) {
      if (before === undefined) return false;
      tree.folders.delete(rel);
      count(tree, -folderCost(rel, before));
      return true;
    }
    if (before === text) return false;
    // A late answer for a folder that has gone would stay for ever.
    if (rel && !isListed(tree, rel)) return false;
    tree.folders.set(rel, text);
    count(tree, cost(rel, text) - cost(rel, before));
    if (before !== undefined) {
      const at = rel ? `${rel}/` : '';
      for (const { name, kind, ignored } of added ? folderEntries(text) : [])
        if (kind === 'dir' && !ignored && !listsFolder(before, name)) added?.push(at + name);
      const lost = folderEntries(before)
        .filter((e) => e.kind === 'dir' && !listsFolder(text, e.name))
        .map((e) => at + e.name);
      if (lost.length)
        drop(tree, (one) => lost.some((dir) => one === dir || one.startsWith(`${dir}/`)));
    }
    return true;
  }
  function build(tree: Tree, rel: string, dir: string): TreeNode[] | undefined {
    const text = tree.folders.get(rel);
    if (text === undefined) return undefined;
    return folderEntries(text).map((entry) => {
      const path = joinPath(dir, entry.name);
      const own = rel ? `${rel}/${entry.name}` : entry.name;
      const expanded = entry.kind === 'dir' && tree.expanded.has(own);
      const children = expanded ? build(tree, own, path) : undefined;
      return { ...entry, path, expanded, ...(children && { children }) };
    });
  }
  function tell(root: string, folders: string[]) {
    for (const rel of folders) for (const cb of unknowns) cb(root, rel);
  }
  function change(root: string, dir: string, make: (tree: Tree, rel: string) => boolean) {
    const tree = held.get(root)?.tree;
    const rel = tree && inside(tree, dir);
    if (!tree || rel === null || rel === undefined) return;
    if (make(tree, rel) && isShown(tree, rel)) told(tree);
    fit();
  }

  return {
    /** Keeps this project's tree, and lets it change, until the answer is called. */
    hold(root: string): () => void {
      let entry = held.get(root);
      if (!entry) {
        const kept = rest.peek(root);
        rest.delete(root);
        const tree = kept ?? {
          root,
          folders: new Map(),
          expanded: new Set(),
          bytes: 0,
          nodes: null,
          since: null,
          readAt: new Map(),
          filledAt: new Map(),
        };
        entry = { tree, holds: 0 };
        held.set(root, entry);
        heldBytes += tree.bytes;
        fit();
      }
      entry.holds++;
      const mine = entry;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        if (--mine.holds > 0) return;
        held.delete(root);
        heldBytes -= mine.tree.bytes;
        // Only paths and texts are kept for a tree nobody looks at.
        mine.tree.nodes = null;
        mine.tree.since = null;
        mine.tree.readAt.clear();
        mine.tree.filledAt.clear();
        if (mine.tree.bytes > 0 && (!listed || listed.has(root))) rest.set(root, mine.tree);
        fit();
      };
    },
    subscribe(root: string, cb: () => void): () => void {
      const all = listeners.get(root) ?? new Set();
      listeners.set(root, all.add(cb));
      return () => {
        all.delete(cb);
        if (!all.size) listeners.delete(root);
      };
    },
    /** The rows of its open folders. The same array until something in them changes. */
    nodes(root: string): TreeNode[] {
      const tree = find(root);
      if (!tree) return NONE;
      tree.nodes ??= build(tree, '', tree.root) ?? NONE;
      return tree.nodes;
    },
    /** What is known to be in a folder, open or not; undefined when that is unknown. */
    entries(root: string, dir: string): DirEntryDTO[] | undefined {
      const tree = find(root);
      const rel = tree && inside(tree, dir);
      const text = rel === null || rel === undefined ? undefined : tree?.folders.get(rel);
      return text === undefined ? undefined : folderEntries(text);
    },
    /** `null`: the folder could not be read, so it is unknown again. `asked`: missing from an older Engine. */
    set(root: string, dir: string, entries: readonly DirEntryDTO[] | null, asked?: number): void {
      const added: string[] = [];
      change(root, dir, (tree, rel) => {
        if (asked !== undefined && (tree.filledAt.get(rel) ?? 0) > asked) return false;
        tree.since?.add(rel);
        if (entries) tree.readAt.set(rel, folderReads.ask());
        return put(tree, rel, entries && folderText(entries), added);
      });
      tell(root, added);
    },
    walkBegins(root: string): void {
      const tree = held.get(root)?.tree;
      if (tree) tree.since = new Set();
    },
    /** `whole`: it was answered to its end, so what it didn't list again is unknown from now on. */
    walkEnds(root: string, whole: boolean): void {
      const tree = held.get(root)?.tree;
      const seen = tree?.since;
      if (!tree || !seen) return;
      tree.since = null;
      if (!whole) return;
      for (const [rel, text] of tree.folders)
        if (!seen.has(rel) && !isShown(tree, rel)) {
          tree.folders.delete(rel);
          count(tree, -folderCost(rel, text));
        }
    },
    /** For `fill`: the moment something is asked for. */
    now: () => folderReads.ask(),
    /**
     * What a walk found, by path inside the project. `asked`: when it was read because it changed, so newer than any
     * walk. Returns the folders that were also read on their own meanwhile, with another list. Either can be the
     * older one, so what is shown stays: rows that go and come back move under a click or a drag.
     */
    fill(root: string, folders: readonly [string, string][], asked?: number): string[] {
      const fresh = asked !== undefined;
      const added: string[] = [];
      const unsure: string[] = [];
      change(root, root, (tree) => {
        let shown = false;
        for (const [rel, text] of folders) {
          if (!fresh && tree.since?.has(rel)) continue;
          if (fresh && (tree.readAt.get(rel) ?? 0) > asked) {
            if (tree.folders.get(rel) !== text) unsure.push(rel);
            continue;
          }
          tree.since?.add(rel);
          if (fresh) tree.filledAt.set(rel, asked);
          if (put(tree, rel, text, fresh ? added : undefined)) shown ||= isShown(tree, rel);
        }
        return shown;
      });
      tell(root, added);
      return unsure;
    },
    /** The folders to list first: those that are open, by path inside the project. */
    open: (root: string): string[] => [...(find(root)?.expanded ?? [])],
    /** The path of a folder inside this project, or null when it is outside it or isn't kept. */
    known(root: string, dir: string): string | null {
      const tree = held.get(root)?.tree;
      const rel = tree ? inside(tree, dir) : null;
      return rel !== null && tree?.folders.has(rel) ? rel : null;
    },
    /** Whether something below this folder is unknown that a walk would list. */
    hasUnknown(root: string, rel: string): boolean {
      const tree = held.get(root)?.tree;
      if (!tree) return false;
      for (let at = rel; at !== ''; at = parentOf(at))
        if (!folderEntries(tree.folders.get(parentOf(at)) ?? '').some(isWalked(nameOf(at))))
          return false;
      const text = tree.folders.get(rel);
      return (
        text === undefined ||
        folderEntries(text).some(
          (e) =>
            e.kind === 'dir' && !e.ignored && !tree.folders.has(rel ? `${rel}/${e.name}` : e.name),
        )
      );
    },
    /** Told when a person opens a folder, and when a new one turns up in a folder that was read before. */
    onUnknown(cb: Unknown): () => void {
      unknowns.add(cb);
      return () => unknowns.delete(cb);
    },
    expand(root: string, dir: string): void {
      const found: string[] = [];
      change(root, dir, (tree, rel) => {
        if (!rel || tree.expanded.has(rel) || !isListed(tree, rel)) return false;
        tree.expanded.add(rel);
        found.push(rel);
        // Isn't shown before its parents are, but its own row changes.
        if (isShown(tree, parentOf(rel))) told(tree);
        return false;
      });
      tell(root, found);
    },
    collapse(root: string, dir: string): void {
      change(root, dir, (tree, rel) => {
        if (tree.expanded.delete(rel) && isShown(tree, parentOf(rel))) told(tree);
        return false;
      });
    },
    collapseAll(root: string): void {
      change(root, root, (tree) => {
        const open = tree.expanded.size > 0;
        tree.expanded.clear();
        return open;
      });
    },
    /** These projects are the ones that listed sessions have. The rest goes as soon as it is off screen. */
    list(roots: Iterable<string>): void {
      const now = new Set(roots);
      listed = now;
      for (const root of [...rest.keys()]) if (!now.has(root)) rest.delete(root);
    },
    /** Access to these is gone, so what is on screen goes too. */
    erase(gone: (root: string) => boolean): void {
      for (const root of [...rest.keys()]) if (gone(root)) rest.delete(root);
      for (const [root, { tree }] of held)
        if (gone(root)) {
          drop(tree, () => true);
          told(tree);
        }
    },
    bytes: () => rest.calculatedSize + heldBytes,
    /** False once what is on screen fills the budget by itself. */
    hasRoom: () => heldBytes < budget,
    roots: () => [...held.keys(), ...rest.keys()],
  };
}
export type TreeStore = ReturnType<typeof createTreeStore>;
