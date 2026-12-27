import { split } from '@conduit/workspace/contracts/machine-id';
import { awaited } from '@conduit/workspace/contracts/no-answer';
import type { ReadTreeRequest, ReadTreeResult } from '@conduit/workspace/contracts/read-tree';
import type { FileDiffDTO } from '@conduit/workspace/protocol';
import {
  callsOn,
  post,
  subscribe,
  subscribeAccessLoss,
  subscribeAsked,
  subscribeSessionLoss,
} from '../bridge';
import { subscribeMachineBack } from '../host/machine-store';
import { scopeDiffArgs } from '../review/review-scope';
import type { SessionSnapshots } from '../source-control/changes-view-model';
import type { DiffReadTarget } from '../source-control/diff-read-queue';
import { createPrewarm, type ShownSession } from './prewarm';
import { createTreeStore, TREES_BYTES } from './tree-store';
import { createWarmDiffs, isCurrent, recentDiffs, SIDE_BYTES, type WarmTarget } from './warm-diffs';
import { TREE_BYTES } from './warm-trees';

function readTree(request: ReadTreeRequest): Promise<ReadTreeResult | null> {
  const { machine, id } = split(request.path);
  return callsOn(machine).readTree({ ...request, path: id });
}

/** By now the answer is lost, which nobody is told. */
const DIFF_MS = 10_000;
/** The replies to reads ahead, by what `awaited` says of them. */
const replies = new Map<string, (doc: FileDiffDTO | null) => void>();
function readDiff(target: WarmTarget): Promise<FileDiffDTO | null> {
  const message = {
    type: 'readDiff',
    path: target.path,
    auto: true,
    maxBytes: SIDE_BYTES,
    ...scopeDiffArgs(target.diffScope ?? 'all'),
  } as const;
  const key = awaited(message) ?? '';
  return new Promise((resolve) => {
    const settle = (doc: FileDiffDTO | null) => {
      clearTimeout(timer);
      replies.delete(key);
      resolve(doc);
    };
    const timer = setTimeout(settle, DIFF_MS, null);
    replies.set(key, settle);
    post(message);
  });
}
const savesData = () =>
  'connection' in navigator &&
  (navigator.connection as { saveData?: boolean } | undefined)?.saveData === true;

export interface ReadAheadView {
  snapshots(): SessionSnapshots;
  /** A diff came that the person may have opened meanwhile. */
  onDiff(target: DiffReadTarget, doc: FileDiffDTO): void;
}

/** What this window keeps, and what reads ahead for it. See docs/specs/2026-12-26-session-prewarm.md. */
export function createReadAhead(phone: boolean) {
  const trees = createTreeStore(phone ? TREES_BYTES.phone : TREES_BYTES.full);
  const diffs = createWarmDiffs();
  function start({ snapshots, onDiff }: ReadAheadView) {
    const made = createPrewarm({
      trees,
      projectBytes: phone ? TREE_BYTES.phone : TREE_BYTES.full,
      readTree,
      readDir: (path) => post({ type: 'readDir', path, auto: true }),
      recent(id) {
        if (phone || savesData()) return [];
        return recentDiffs(snapshots()[id])?.filter((t) => !diffs.has(id, t)) ?? null;
      },
      readDiff,
      warmed(id, target, doc) {
        if (isCurrent(snapshots()[id]?.[target.root], target) && diffs.set(id, target, doc))
          onDiff(target, doc);
      },
      hidden: () => document.visibilityState === 'hidden',
    });
    const on = (machine: string) => (path: string) => split(path).machine === machine;
    /** Connected, but what they can do may only come with their next state. */
    const returned = new Set<string>();
    const stops = [
      subscribeMachineBack((machine) => {
        returned.add(machine);
        made.back(on(machine));
      }),
      subscribe((msg, machine) => {
        if (msg.type === 'state' && machine && returned.delete(machine)) made.back(on(machine));
        if (msg.type === 'term:data') made.output(msg.sessionId);
        else if (msg.type === 'fsChanged') made.fsChanged(msg.folders, msg.dirs);
        else if (msg.type === 'repoDelta') diffs.changed(msg.repos);
        const answer = awaited(msg);
        if (!answer) return;
        if (msg.type === 'fileDiff') replies.get(answer)?.(msg.doc);
        made.answered(answer);
      }),
      subscribeAsked(made.asked),
      subscribeAccessLoss((machine) => made.lost(on(machine))),
      subscribeSessionLoss((id) => made.lost((one) => one === id)),
    ];
    document.addEventListener('visibilitychange', made.pump);
    return {
      show(sessions: readonly ShownSession[]) {
        made.show(sessions);
        diffs.show(sessions.map(({ id }) => id));
      },
      /** There may be new snapshots. */
      pump: made.pump,
      stop() {
        document.removeEventListener('visibilitychange', made.pump);
        for (const stop of stops) stop();
        made.dispose();
      },
    };
  }
  return { trees, diffs, start };
}
export type ReadAhead = ReturnType<typeof createReadAhead>;
