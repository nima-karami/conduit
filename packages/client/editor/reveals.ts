import { canonicalPath } from '@conduit/workspace/canonical-path';
import type { GroupIndex } from './doc-groups';
import type { CursorPos } from './editor-nav';

// Pending reveal targets keyed by the abs path that App opens, consumed by CodeViewer.
// see split-editor plan Contracts → Reveal: a staged group is consumed by that group's viewer only.
const reveals = new Map<string, { pos: CursorPos; group?: GroupIndex }>();
const key = canonicalPath;

// An ALREADY-mounted CodeViewer (target file is an open tab) won't re-run its onMount
// reveal, so it subscribes here and reveals live when a hit for its path is staged.
const revealSubs = new Set<(path: string) => void>();
export function subscribeReveal(cb: (path: string) => void): () => void {
  revealSubs.add(cb);
  return () => revealSubs.delete(cb);
}

function revealFor(path: string, group?: GroupIndex) {
  const staged = reveals.get(key(path));
  if (!staged) return undefined;
  if (group !== undefined && staged.group !== undefined && staged.group !== group) return undefined;
  return staged;
}

export function setReveal(path: string, pos: CursorPos, group?: GroupIndex): void {
  const k = key(path);
  reveals.set(k, { pos, group });
  for (const cb of revealSubs) cb(k);
}
export function takeReveal(path: string, group: GroupIndex): CursorPos | undefined {
  const staged = revealFor(path, group);
  if (!staged) return undefined;
  reveals.delete(key(path));
  return staged.pos;
}

/** Drop a staged reveal nobody consumed (a background tab closed before it was ever viewed). With
 *  a group, only a reveal staged for that group: its tab is leaving it. */
export function clearReveal(path: string, group?: GroupIndex): void {
  const k = key(path);
  if (group === undefined || reveals.get(k)?.group === group) reveals.delete(k);
}

/** A reveal staged for `from` follows its tab to `to`. */
export function moveReveal(path: string, from: GroupIndex, to: GroupIndex): void {
  const k = key(path);
  const staged = reveals.get(k);
  if (staged?.group !== from) return;
  reveals.set(k, { pos: staged.pos, group: to });
  for (const cb of revealSubs) cb(k);
}

// Peek without consuming, so a viewer can let an explicit reveal WIN over a saved-scroll
// restore (spec 2026-06-30 §3 reveal-vs-restore): the reveal effect still consumes it.
export function hasReveal(path: string, group?: GroupIndex): boolean {
  return revealFor(path, group) !== undefined;
}

/** The staged, not yet consumed target: where a still-mounting editor for `path` will land. */
export function peekReveal(path: string, group?: GroupIndex): CursorPos | undefined {
  return revealFor(path, group)?.pos;
}

// App registers how to open a file (as a doc tab) at a position; every code-jump producer calls
// it. The opener stages the reveal itself, after recording the jump in navigation history.
let opener: ((absPath: string, pos: CursorPos, group?: GroupIndex) => void) | null = null;
export function setDefinitionOpener(
  fn: (absPath: string, pos: CursorPos, group?: GroupIndex) => void,
): void {
  opener = fn;
}
export function openDefinitionFile(absPath: string, pos: CursorPos, group?: GroupIndex): void {
  opener?.(absPath, pos, group);
}

// Cursor-position bus (E3 breadcrumbs): CodeViewer publishes; BreadcrumbBar subscribes.
// The path + 0-based offset lets the bar map to the enclosing symbol chain without
// re-reading the model.

export interface CursorEvent {
  path: string;
  offset: number;
  group: GroupIndex;
}

type CursorListener = (e: CursorEvent) => void;
const cursorSubs = new Set<CursorListener>();

export function subscribeCursor(cb: CursorListener): () => void {
  cursorSubs.add(cb);
  return () => cursorSubs.delete(cb);
}

export function publishCursor(e: CursorEvent): void {
  for (const cb of cursorSubs) cb(e);
}
