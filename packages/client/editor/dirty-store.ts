import { nextDirtySet } from './dirty-state';

/**
 * Shared dirty-state store (I2). The CodeViewer (which owns the Monaco model and
 * the on-disk baseline) updates a path's dirty flag here; the tab bar subscribes to
 * render the unsaved-changes dot. A tiny external store rather than React context so
 * the editor's per-keystroke updates don't have to thread props up through the tree.
 *
 * Keyed by file PATH (the doc tab id is `file:${path}`), matching how files are
 * keyed everywhere else in the renderer.
 */

type Listener = () => void;

let dirty: ReadonlySet<string> = new Set();
let files: ReadonlySet<string> = new Set();
const documentDrafts = new Set<string>();
const listeners = new Set<Listener>();

function notify(next: ReadonlySet<string>) {
  if (next === dirty) return; // membership unchanged — skip the re-render
  dirty = next;
  listeners.forEach((l) => {
    l();
  });
}

function refresh(path: string) {
  const isDirty = files.has(path) || documentDrafts.has(path);
  if (dirty.has(path) === isDirty) return;
  const next = new Set(dirty);
  if (isDirty) next.add(path);
  else next.delete(path);
  notify(next);
}

/** Recompute `path`'s dirty flag from its on-disk baseline vs the live buffer. */
export function updateDirty(path: string, baseline: string, buffer: string): void {
  files = nextDirtySet(files, path, baseline, buffer);
  refresh(path);
}

/** A file tab can close while its project document editor still has edits. */
export function clearDirty(path: string): void {
  if (!files.has(path)) return;
  const next = new Set(files);
  next.delete(path);
  files = next;
  refresh(path);
}

export function setDocumentDirty(path: string, pending: boolean): void {
  if (pending) documentDrafts.add(path);
  else documentDrafts.delete(path);
  refresh(path);
}

/** Snapshot of the dirty set (stable reference until membership changes). */
export function getDirtySnapshot(): ReadonlySet<string> {
  return dirty;
}

export function subscribeDirty(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
