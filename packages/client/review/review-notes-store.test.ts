import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostToWebview, WebviewToHost } from '../../workspace/protocol';
import { anchorFor } from '../../workspace/review/review-notes';
import {
  getNotesSnapshot,
  loadNotesFor,
  notesFor,
  notesLoaded,
  patchNotes,
  retryReviewNote,
  subscribeNotes,
} from './review-notes-store';

const bus = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  emit: (_m: HostToWebview): void => {},
}));

vi.mock('../bridge', () => ({
  post: (m: WebviewToHost) => {
    bus.posted.push(m);
  },
  subscribe: (cb: (m: HostToWebview) => void) => {
    bus.emit = cb;
    return () => {};
  },
}));

const ROOT = 'C:/work/repo';
const note = (id: string) => ({
  id,
  path: 'src/foo.ts',
  side: 'new' as const,
  line: 1,
  anchor: anchorFor('a', null, null),
  snippet: 'a',
  body: 'why?',
  createdAt: '2026-08-28T10:00:00.000Z',
});

beforeEach(() => {
  bus.posted.length = 0;
});

describe('review notes store', () => {
  it('is NOT loaded for a root until a push lands, and posts one load request per root', () => {
    expect(notesLoaded(getNotesSnapshot(), ROOT)).toBe(false);
    loadNotesFor(ROOT);
    loadNotesFor(ROOT);
    expect(bus.posted).toEqual([{ type: 'review:loadNotes', root: 'c:/work/repo' }]);

    bus.emit({ type: 'review:notes', root: 'c:/work/repo', notes: [] });
    expect(notesLoaded(getNotesSnapshot(), ROOT)).toBe(true);
    expect(notesFor(getNotesSnapshot(), ROOT)).toEqual([]);
  });

  it('folds a root key case-insensitively only for a drive-letter root', () => {
    bus.emit({ type: 'review:notes', root: 'C:/Work/Repo', notes: [note('a')] });
    expect(notesFor(getNotesSnapshot(), 'c:/work/repo')).toHaveLength(1);
  });

  it('applies a patch optimistically and posts it', () => {
    bus.emit({ type: 'review:notes', root: ROOT, notes: [] });
    const seen: number[] = [];
    const off = subscribeNotes(() => {
      seen.push(notesFor(getNotesSnapshot(), ROOT).length);
    });

    patchNotes(ROOT, { op: 'add', note: note('n1') });
    expect(notesFor(getNotesSnapshot(), ROOT)).toHaveLength(1);
    expect(seen).toEqual([1]);
    expect(bus.posted.at(-1)).toEqual({
      type: 'review:setNotes',
      root: 'c:/work/repo',
      patch: { op: 'add', note: note('n1') },
    });
    off();
    bus.emit({ type: 'review:notes', root: ROOT, notes: [note('n1')] });
  });

  it('resends only an unanswered request, with the same id, even across conflicting snapshots', () => {
    vi.useFakeTimers();
    const root = '/restarting';
    const original = note('n1');
    const edit = { op: 'edit', id: 'n1', body: 'Keep this' } as const;
    const otherEdit = { ...original, body: 'Newer text from another window' };
    try {
      bus.emit({ type: 'review:notes', root, notes: [original], writeResults: true });
      patchNotes(root, edit);
      const request = bus.posted[0];
      expect(request).toMatchObject({
        type: 'review:setNotes',
        requestId: expect.any(Number),
        baseBody: original.body,
        patch: edit,
      });
      if (request.type !== 'review:setNotes' || request.requestId === undefined)
        throw Error('Missing write id');
      bus.emit({ type: 'review:notes', root, notes: [otherEdit, note('n2')], writeResults: true });
      expect(notesFor(getNotesSnapshot(), root)[0].body).toBe(edit.body);
      vi.advanceTimersToNextTimer();
      expect(bus.posted).toEqual([request, request]);
      bus.emit({ type: 'review:writeResult', requestId: request.requestId, status: 'saved' });
      expect(notesFor(getNotesSnapshot(), root)[0].body).toBe(otherEdit.body);
      vi.advanceTimersByTime(60_000);
      expect(bus.posted).toEqual([request, request]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a deletion over older answers while the add and delete settle by id', () => {
    const root = '/delete-order';
    const original = note('n1');
    const add = { op: 'add', note: original } as const;
    const remove = { op: 'delete', id: original.id } as const;
    bus.emit({ type: 'review:notes', root, notes: [], writeResults: true });
    patchNotes(root, add);
    patchNotes(root, remove);
    const request = bus.posted[0];
    expect(bus.posted).toEqual([expect.objectContaining({ type: 'review:setNotes', patch: add })]);
    bus.emit({ type: 'review:notes', root, notes: [], writeResults: true });
    bus.emit({ type: 'review:notes', root, notes: [original], writeResults: true });
    expect(notesFor(getNotesSnapshot(), root)).toEqual([]);
    if (request.type !== 'review:setNotes' || request.requestId === undefined)
      throw Error('Missing write id');
    bus.emit({ type: 'review:writeResult', requestId: request.requestId, status: 'saved' });
    const deletion = bus.posted[1];
    expect(deletion).toMatchObject({ type: 'review:setNotes', patch: remove });
    if (deletion.type !== 'review:setNotes' || deletion.requestId === undefined)
      throw Error('Missing delete id');
    bus.emit({ type: 'review:notes', root, notes: [], writeResults: true });
    bus.emit({ type: 'review:writeResult', requestId: deletion.requestId, status: 'saved' });
    expect(notesFor(getNotesSnapshot(), root)).toEqual([]);
  });

  it.each(['failed', 'refused', 'changed', 'gone'] as const)(
    'keeps the text of a %s edit for the person and sends the next change',
    (status) => {
      vi.useFakeTimers();
      try {
        const root = `/failure-${status}`;
        const original = note('n1');
        const other = note('n2');
        const edit = { op: 'edit', id: 'n1', body: 'Pending text' } as const;
        bus.emit({ type: 'review:notes', root, notes: [original, other], writeResults: true });
        patchNotes(root, edit);
        patchNotes(root, { op: 'delete', id: 'n2' });
        const first = bus.posted[0];
        if (first.type !== 'review:setNotes' || first.requestId === undefined)
          throw Error('Missing write id');
        bus.emit({
          type: 'review:notes',
          root,
          notes: status === 'gone' ? [other] : [original, other],
          writeResults: true,
        });
        bus.emit({ type: 'review:writeResult', requestId: first.requestId, status });
        expect(getNotesSnapshot().failures.find(({ root: r }) => r === root)).toMatchObject({
          id: first.requestId,
          status,
          change: { patch: edit },
        });
        const next = bus.posted[1];
        expect(next).toMatchObject({ type: 'review:setNotes', patch: { op: 'delete', id: 'n2' } });
        if (next.type !== 'review:setNotes' || next.requestId === undefined)
          throw Error('Missing delete id');
        bus.emit({ type: 'review:writeResult', requestId: next.requestId, status: 'saved' });
        vi.advanceTimersByTime(60_000);
        expect(bus.posted).toEqual([first, next]);
        retryReviewNote(first.requestId);
        const retry = bus.posted[2];
        if (retry.type !== 'review:setNotes' || retry.requestId === undefined)
          throw Error('Missing retry id');
        expect(retry.requestId).not.toBe(first.requestId);
        expect(retry.patch).toMatchObject(
          status === 'gone' ? { op: 'add', note: { body: edit.body } } : edit,
        );
        bus.emit({ type: 'review:writeResult', requestId: retry.requestId, status: 'saved' });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('leaves other roots untouched on a push', () => {
    bus.emit({ type: 'review:notes', root: '/a', notes: [note('a')] });
    bus.emit({ type: 'review:notes', root: '/b', notes: [note('b')] });
    expect(notesFor(getNotesSnapshot(), '/a')).toHaveLength(1);
    expect(notesFor(getNotesSnapshot(), '/b')).toHaveLength(1);
  });

  it('returns a STABLE empty array for an unknown root, so a memo does not re-run', () => {
    const a = notesFor(getNotesSnapshot(), '/never-loaded');
    const b = notesFor(getNotesSnapshot(), '/never-loaded');
    expect(a).toBe(b);
  });
});
