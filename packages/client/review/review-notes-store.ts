import { split } from '@conduit/workspace/contracts/machine-id';
import type { ReviewNote, ReviewNotePatch } from '@conduit/workspace/protocol';
import { normalizeRoot } from '@conduit/workspace/review-marks';
import { applyNotePatch, newNoteId } from '@conduit/workspace/review-notes';
import { post, subscribe } from '../bridge';
import { createReviewWrites, type ReviewWriteFailure } from './review-writes';

/**
 * Renderer mirror of the host's per-repo review notes (spec 2026-08-27-review-supercharge §2
 * Lane F). A module-singleton external store, mirroring review-marks-store.ts: views read it with
 * useSyncExternalStore and the host stays the single owner of the artifact.
 *
 * The load gate is PER ROOT (not one global flag as the marks store has): notes are a per-project
 * artifact the host only reads when asked, so "no notes yet" and "not asked yet" are different
 * answers and only the second one may disable a control (§4).
 */

export interface NotesSnapshot {
  byRoot: ReadonlyMap<string, readonly ReviewNote[]>;
  failures: readonly ReviewWriteFailure<NoteWrite>[];
}

type Listener = () => void;

/** Stable identity so a memo over "this root has no notes" doesn't re-run every render. */
const EMPTY: readonly ReviewNote[] = [];

type NoteWrite = { patch: ReviewNotePatch; original?: ReviewNote };

let snapshot: NotesSnapshot = { byRoot: new Map(), failures: [] };
const listeners = new Set<Listener>();
const requested = new Set<string>();
const saved = new Map<string, readonly ReviewNote[]>();
const answers = new Set<string | null>();
const writes = createReviewWrites<NoteWrite>({
  send(root, { patch, original }, requestId) {
    post({
      type: 'review:setNotes',
      requestId,
      root,
      patch,
      ...(original ? { baseBody: original.body } : {}),
    });
  },
  changed: publishRoot,
  retainFailure: ({ patch }, status) => status !== 'gone' || patch.op === 'edit',
});

function set(key: string, notes: readonly ReviewNote[]): void {
  const byRoot = new Map(snapshot.byRoot);
  byRoot.set(key, notes);
  snapshot = { byRoot, failures: writes.failures() };
  listeners.forEach((l) => {
    l();
  });
}

function publishRoot(root: string) {
  set(
    root,
    writes
      .pending(root)
      .reduce<readonly ReviewNote[]>(
        (notes, { patch }) => applyNotePatch(notes, patch),
        saved.get(root) ?? EMPTY,
      ),
  );
}

subscribe((msg, machine) => {
  if (msg.type === 'review:writeResult') writes.receive(msg);
  if (msg.type === 'review:notes') {
    const root = normalizeRoot(msg.root);
    if (msg.writeResults) answers.add(machine ?? split(root).machine);
    saved.set(root, msg.notes);
    publishRoot(root);
  }
});

export function subscribeNotes(cb: Listener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function getNotesSnapshot(): NotesSnapshot {
  return snapshot;
}

export function notesFor(snap: NotesSnapshot, root: string): readonly ReviewNote[] {
  return snap.byRoot.get(normalizeRoot(root)) ?? EMPTY;
}

/** The load gate: false until the host has answered for THIS root. */
export function notesLoaded(snap: NotesSnapshot, root: string): boolean {
  return snap.byRoot.has(normalizeRoot(root));
}

/** Ask the host to read + watch a repo's notes. Idempotent per root for the window's lifetime. */
export function loadNotesFor(root: string): void {
  const key = normalizeRoot(root);
  if (!key || requested.has(key)) return;
  requested.add(key);
  post({ type: 'review:loadNotes', root: key });
}

export function patchNotes(root: string, patch: ReviewNotePatch): void {
  const key = normalizeRoot(root);
  const current = notesFor(snapshot, key);
  if (answers.has(split(key).machine)) {
    const original = patch.op === 'edit' ? current.find(({ id }) => id === patch.id) : undefined;
    writes.push(key, { patch, original });
    return;
  }
  set(key, applyNotePatch(current, patch));
  post({ type: 'review:setNotes', root: key, patch });
}

export function retryReviewNote(id: number) {
  writes.retry(id, ({ root, change: { patch, original }, status }) => {
    if (patch.op !== 'edit') return { patch };
    if (status === 'gone' && original) {
      const { resolvedAt: _resolved, sentAt: _sent, ...note } = original;
      return {
        patch: {
          op: 'add',
          note: { ...note, id: newNoteId(), body: patch.body, createdAt: new Date().toISOString() },
        },
      };
    }
    return { patch, original: saved.get(root)?.find((note) => note.id === patch.id) ?? original };
  });
}

export const discardReviewNote = writes.discard;
