import fs from 'node:fs';
import path from 'node:path';
import { watchDirWhilePresent } from '@conduit/node-support/watch-dir';
import {
  MAX_DOCUMENT_BYTES,
  readReviewNotesForProject,
  UnreadableDocument,
} from '@conduit/node-support/workbench/conduit-fs';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { serializeReviewNotesArtifact } from '@conduit/workspace/conduit-store';
import { readRegularSync } from '@conduit/workspace/open-regular';
import { entryPlaceOf, placeOf, stillAt } from '@conduit/workspace/place';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import {
  isMark,
  marksFor,
  normalizeRoot,
  parseMarksFile,
  type ReviewMark,
  serializeMarksFile,
  setMark,
} from '@conduit/workspace/review-marks';
import {
  applyNotePatch,
  notesFingerprint,
  type ReviewNotesData,
} from '@conduit/workspace/review-notes';
import { ExpiringCache } from '@conduit/workspace/workbench/expiring-cache';
import { deniedUnder } from '../../network/remote-operations/git-guard';
import { contained, permitted, type WindowScope } from './scope';

export type ReviewNotes = Extract<HostToWebview, { type: 'review:notes' }>;
type WriteResult = Extract<HostToWebview, { type: 'review:writeResult' }>;
type ReviewAction = 'files.read' | 'files.write';

// A workbench connection can reopen while the Engine retains the result of its last write.
const results = new ExpiringCache<string, WriteResult>({ maxEntries: 4_096, ttlMs: 15 * 60_000 });

/** One that is too large throws: taken for an absent one, it would be saved over. */
function read(file: string) {
  try {
    const data = readRegularSync(file, MAX_DOCUMENT_BYTES);
    if (typeof data === 'number') throw new Error(`${path.basename(file)} is too large to open`);
    return data.toString('utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export function createReview(
  d: WindowScope & {
    userData: string;
    reviewClient: string;
    ownerRepo(root: string, action: ReviewAction): boolean;
    savedNotes?(message: ReviewNotes): void;
  },
) {
  const marksPath = path.join(d.userData, 'review-marks.json');
  function readMarks() {
    try {
      return parseMarksFile(read(marksPath));
    } catch (error) {
      throw new UnreadableDocument(marksPath, error);
    }
  }
  const loaded = new Map<string, string>();
  let watch: ReturnType<typeof watchDirWhilePresent> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watched: string | undefined;
  let fingerprint: string | undefined;
  const stopWatching = () => {
    watched = undefined;
    watch?.close();
    watch = undefined;
    clearTimeout(timer);
  };
  const allowsRoot = (root: string, action: ReviewAction) =>
    permitted(d, root, undefined, action) || d.ownerRepo(root, action);
  const notesFile = (root: string) => path.join(root, '.conduit', 'review-notes.json');
  const allowsNotes = (root: string, action: ReviewAction) => {
    const file = notesFile(root);
    // The folder too: the file is made and deleted there.
    const both = [path.dirname(file), file];
    return (
      both.every((at) => contained(at, [root])) &&
      (d.ownerRepo(root, action) ||
        [root, ...both].every((at) => permitted(d, at, undefined, action)))
    );
  };
  function visibleIn(root: string, action: ReviewAction) {
    if (d.owner) return () => true;
    const repo = d.ownerRepo(root, action);
    return (target: string) =>
      !deniedUnder(root, target, (file) => permitted(d, file) || (repo && contained(file, [root])));
  }

  function filterNotes(message: ReviewNotes): ReviewNotes | null {
    const root = loaded.get(message.root) ?? message.root;
    if (!allowsNotes(root, 'files.read')) return null;
    const visible = visibleIn(root, 'files.read');
    return { ...message, notes: message.notes.filter((note) => visible(note.path)) };
  }

  function tellNotes(message: ReviewNotes) {
    if (!loaded.has(message.root)) return;
    const shown = filterNotes(message);
    if (!shown) return;
    if (watched === message.root)
      fingerprint = notesFingerprint({ version: 1, notes: message.notes });
    d.emit(shown);
  }

  function filterMarks(root: string, marks: readonly ReviewMark[]): ReviewMark[] | null {
    if (!allowsRoot(root, 'files.read')) return null;
    const visible = visibleIn(root, 'files.read');
    return marks.filter((mark) => visible(mark.path));
  }
  function marks() {
    const data = readMarks();
    return Object.keys(data.repos).flatMap((root) => {
      const shown = filterMarks(root, marksFor(data, root));
      return shown ? [{ root, marks: shown }] : [];
    });
  }
  const writeKey = (id: number) => JSON.stringify([d.userData, d.reviewClient, id]);
  function answer(requestId: number | undefined, status: WriteResult['status'], message?: string) {
    if (requestId === undefined) {
      if (message) d.emit({ type: 'error', message });
      return;
    }
    const reply: WriteResult = {
      type: 'review:writeResult',
      requestId,
      status,
      ...(message ? { message } : {}),
    };
    results.set(writeKey(requestId), reply);
    d.emit(reply);
  }
  function scanFailed(requestId: number) {
    const previous = results.get(writeKey(requestId));
    if (previous) d.emit(previous);
    else answer(requestId, 'failed', 'Could not scan repositories.');
  }
  function post(
    m: Extract<WebviewToHost, { type: 'review:setMark' | 'review:setNotes' | 'review:loadNotes' }>,
  ) {
    const root = normalizeRoot(m.root);
    const requestId = m.type === 'review:loadNotes' ? undefined : m.requestId;
    const reply = (status: WriteResult['status'], message?: string) =>
      answer(requestId, status, message);
    const refused = () =>
      reply(
        'refused',
        m.type === 'review:setMark'
          ? 'Could not save review marks.'
          : d.owner
            ? 'Could not save notes: No access'
            : 'Could not save notes.',
      );
    try {
      const writing = m.type !== 'review:loadNotes';
      const action = writing ? 'files.write' : 'files.read';
      if (!root || !allowsRoot(m.root, action)) {
        if (writing) refused();
        return;
      }
      const previous = requestId === undefined ? undefined : results.get(writeKey(requestId));
      if (previous) return d.emit(previous);
      if (m.type === 'review:setMark') {
        if (!isMark(m.mark) || !allowsRoot(m.root, 'files.read')) return refused();
        if (!visibleIn(m.root, action)(m.mark.path)) return refused();
        const data = setMark(readMarks(), root, m.mark, m.on);
        const text = serializeMarksFile(data);
        if (Buffer.byteLength(text) > MAX_DOCUMENT_BYTES) throw new Error('Too many review marks');
        atomicWriteFileSync(marksPath, text);
        d.emit({ type: 'review:marks', repos: [{ root, marks: marksFor(data, root) }] });
        return reply('saved');
      }
      const dir = path.join(m.root, '.conduit');
      const name = 'review-notes.json';
      const file = path.join(dir, name);
      const safe = () => allowsNotes(m.root, action);
      const [place, entry] = [placeOf(file), entryPlaceOf(file)];
      if (!safe()) {
        if (writing) refused();
        return;
      }
      if (m.type === 'review:loadNotes') loaded.set(root, m.root);
      const current = readReviewNotesForProject(m.root);
      const shown = (notes: ReviewNotesData['notes']) => {
        const visible = visibleIn(m.root, action);
        return notes.filter((note) => visible(note.path));
      };
      const sendNotes = (notes: ReviewNotesData['notes']) =>
        d.emit({ type: 'review:notes', root, notes: shown(notes), writeResults: true });
      if (m.type === 'review:loadNotes') {
        stopWatching();
        watched = root;
        fingerprint = notesFingerprint(current);
        sendNotes(current.notes);
        watch = watchDirWhilePresent(dir, { recursive: false }, (_, filename) => {
          if (filename && filename !== name) return;
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (!safe()) return stopWatching();
            try {
              const external = readReviewNotesForProject(m.root);
              const next = notesFingerprint(external);
              if (next === fingerprint) return;
              fingerprint = next;
              sendNotes(external.notes);
            } catch {
              /* A concurrent rename can temporarily prevent reading the file. */
            }
          }, 250);
        });
        return;
      }
      const patch = m.patch;
      const ids = new Set(
        patch.op === 'sent' ? patch.ids : [patch.op === 'add' ? patch.note.id : patch.id],
      );
      const visible = visibleIn(m.root, action);
      if (
        (patch.op === 'add' && !visible(patch.note.path)) ||
        current.notes.some((n) => ids.has(n.id) && !visible(n.path))
      )
        return refused();
      if (requestId !== undefined && (patch.op === 'edit' || patch.op === 'resolve')) {
        const target = current.notes.find((note) => note.id === patch.id);
        if (!target) {
          sendNotes(current.notes);
          return reply('gone');
        }
        if (patch.op === 'edit' && target.body !== patch.body && target.body !== m.baseBody) {
          sendNotes(current.notes);
          return reply('changed');
        }
      }
      const next: ReviewNotesData = { version: 1, notes: applyNotePatch(current.notes, m.patch) };
      if (patch.op === 'add' && !next.notes.some((note) => note.id === patch.note.id))
        return reply('failed', 'Could not add another review note.');
      if (notesFingerprint(next) !== notesFingerprint(current)) {
        if (next.notes.length === 0) {
          // A link goes itself, not what it leads to.
          if (!entry || !stillAt(entry, entryPlaceOf)) return refused();
          fs.rmSync(entry, { force: true });
        } else {
          if (!place || !stillAt(place)) return refused();
          fs.mkdirSync(path.dirname(place), { recursive: true });
          if (!stillAt(place)) return refused();
          atomicWriteFileSync(place, serializeReviewNotesArtifact(next));
        }
        d.savedNotes?.({ type: 'review:notes', root, notes: next.notes, writeResults: true });
      }
      if (watched === root) fingerprint = notesFingerprint(next);
      sendNotes(next.notes);
      reply('saved');
    } catch (error) {
      if (m.type === 'review:loadNotes') {
        stopWatching();
        d.emit({ type: 'review:notes', root, notes: [], writeResults: true });
        if (error instanceof UnreadableDocument) d.emit({ type: 'error', message: error.message });
        return;
      }
      reply(
        'failed',
        m.type === 'review:setNotes'
          ? (d.owner && error instanceof Error) || error instanceof UnreadableDocument
            ? `Could not save notes: ${error.message}`
            : 'Could not save notes.'
          : requestId !== undefined && error instanceof UnreadableDocument
            ? `Could not save review marks: ${error.message}`
            : 'Could not save review marks.',
      );
    }
  }
  return {
    post,
    scanFailed,
    close() {
      loaded.clear();
      stopWatching();
    },
    marks,
    filterMarks,
    filterNotes,
    tellNotes,
  };
}
