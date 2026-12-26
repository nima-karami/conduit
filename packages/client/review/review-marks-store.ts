import { split } from '@conduit/workspace/contracts/machine-id';
import type { ReviewMark } from '@conduit/workspace/protocol';
import { applyMarksPush, normalizeRoot, setMarkList } from '@conduit/workspace/review-marks';
import { post, subscribe } from '../bridge';
import { createReviewWrites, type ReviewWriteFailure } from './review-writes';

/** The host owns the marks file; the renderer keeps pending writes over the latest snapshot. */
export interface MarksSnapshot {
  loaded: boolean;
  byRoot: ReadonlyMap<string, readonly ReviewMark[]>;
  failures: readonly ReviewWriteFailure<MarkWrite>[];
}

type Listener = () => void;
type MarkWrite = { mark: ReviewMark; on: boolean };

let snapshot: MarksSnapshot = { loaded: false, byRoot: new Map(), failures: [] };
let saved: ReadonlyMap<string, readonly ReviewMark[]> = new Map();
const listeners = new Set<Listener>();
const answers = new Set<string | null>();

const writes = createReviewWrites<MarkWrite>({
  send: (root, change, requestId) => post({ type: 'review:setMark', requestId, root, ...change }),
  changed: (root) => publish(new Map(snapshot.byRoot).set(root, marksAt(root))),
  retainFailure: () => true,
});

function marksAt(root: string): readonly ReviewMark[] {
  return writes
    .pending(root)
    .reduce<readonly ReviewMark[]>(
      (marks, { mark, on }) => setMarkList(marks, mark, on),
      saved.get(root) ?? [],
    );
}

function publish(byRoot: ReadonlyMap<string, readonly ReviewMark[]>): void {
  snapshot = { loaded: true, byRoot, failures: writes.failures() };
  listeners.forEach((listener) => {
    listener();
  });
}

subscribe((msg, machine) => {
  if (msg.type === 'review:writeResult') writes.receive(msg);
  if (msg.type !== 'review:marks') return;
  if (msg.writeResults) answers.add(machine ?? null);
  saved = applyMarksPush(saved, msg.repos);
  const byRoot = new Map(snapshot.byRoot);
  for (const { root } of msg.repos) {
    const key = normalizeRoot(root);
    byRoot.set(key, marksAt(key));
  }
  publish(byRoot);
});

export function subscribeMarks(cb: Listener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function getMarksSnapshot(): MarksSnapshot {
  return snapshot;
}

export function setReviewMark(root: string, mark: ReviewMark, on: boolean): void {
  const key = normalizeRoot(root);
  if (answers.has(split(key).machine)) {
    writes.push(key, { mark, on });
    return;
  }
  publish(new Map(snapshot.byRoot).set(key, setMarkList(snapshot.byRoot.get(key) ?? [], mark, on)));
  post({ type: 'review:setMark', root: key, mark, on });
}

export const retryReviewMark = (id: number) => writes.retry(id, ({ change }) => change);
export const discardReviewMark = writes.discard;
