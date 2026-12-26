import type { HostToWebview } from '@conduit/workspace/protocol';

type Result = Extract<HostToWebview, { type: 'review:writeResult' }>;
type Failure = Exclude<Result['status'], 'saved'>;
export type ReviewWriteFailure<Change> = {
  root: string;
  id: number;
  change: Change;
  status: Failure;
  message?: string;
};

const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_MS = 30_000;
const seed = crypto.getRandomValues(new Uint32Array(2));
let nextId = seed[0] * 65_536 + (seed[1] & 65_535) + 1;

type Write<Change> = { id: number; change: Change };
type Work<Change> = {
  writes: Write<Change>[];
  delay: number;
  timer?: ReturnType<typeof setTimeout>;
};

/** A snapshot can include someone else's newer edit. Only this write's result can stop its retry. */
export function createReviewWrites<Change>({
  send,
  changed,
  retainFailure,
}: {
  send(root: string, change: Change, id: number): void;
  changed(root: string): void;
  retainFailure(change: Change, status: Failure): boolean;
}) {
  const pending = new Map<string, Work<Change>>();
  const byId = new Map<number, string>();
  const failed = new Map<number, ReviewWriteFailure<Change>>();

  function post(root: string, work: Work<Change>) {
    work.timer = setTimeout(() => {
      work.delay = Math.min(work.delay * 2, MAX_RETRY_MS);
      post(root, work);
    }, work.delay);
    const { change, id } = work.writes[0];
    send(root, change, id);
  }

  function push(root: string, change: Change) {
    const id = nextId++;
    byId.set(id, root);
    const work = pending.get(root);
    if (work) {
      work.writes.push({ id, change });
      changed(root);
      return;
    }
    const first = { writes: [{ id, change }], delay: FIRST_RETRY_MS };
    pending.set(root, first);
    changed(root);
    post(root, first);
  }

  return {
    push,
    pending: (root: string) => pending.get(root)?.writes.map(({ change }) => change) ?? [],
    failures: () => [...failed.values()],
    retry(id: number, revise: (failure: ReviewWriteFailure<Change>) => Change | undefined) {
      const failure = failed.get(id);
      if (!failure) return;
      const change = revise(failure);
      if (!change) return;
      failed.delete(id);
      push(failure.root, change);
    },
    discard(id: number) {
      const failure = failed.get(id);
      if (!failure) return;
      failed.delete(id);
      changed(failure.root);
    },
    receive({ requestId, status, message }: Result) {
      const root = byId.get(requestId);
      if (root === undefined) return;
      const work = pending.get(root);
      const current = work?.writes[0];
      if (!work || !current || current.id !== requestId) return;
      byId.delete(requestId);
      clearTimeout(work.timer);
      work.writes.shift();
      work.delay = FIRST_RETRY_MS;
      if (!work.writes.length) pending.delete(root);
      if (status !== 'saved' && retainFailure(current.change, status))
        failed.set(requestId, { root, id: requestId, change: current.change, status, message });
      changed(root);
      if (work.writes.length) post(root, work);
    },
  };
}
