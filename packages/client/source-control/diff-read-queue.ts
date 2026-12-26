// At most one `readDiff` in flight per open-tab key. The protocol carries no request id, so
// without this an older reply could land after a newer one and overwrite it. See spec
// 2026-09-22-scoped-diff-tabs §3 "Ordering".

import type { DiffTabScope } from '@conduit/workspace/protocol';
import type { OpenDoc } from '../editor/docs';
import { diffTabKey } from './diff-tab-scope';

/** By now the answer is lost: the machine refused, or a connection ended. */
const ANSWER_MS = 30_000;

export interface DiffReadTarget {
  path: string;
  diffScope?: DiffTabScope;
  /** The app reads again by itself. */
  auto?: true;
}

export interface DiffReadQueue {
  /** Content may be stale: post now if idle, else mark dirty (one re-post when the reply lands). */
  request(target: DiffReadTarget): void;
  /** Content is missing: post only if nothing is in flight for this key; never marks dirty. */
  ensure(target: DiffReadTarget): void;
  /** A fileDiff for `key` arrived: re-post once if dirty, else go idle. Unknown keys are ignored. */
  settle(key: string): void;
}

export function createDiffReadQueue(send: (target: DiffReadTarget) => void): DiffReadQueue {
  const state = new Map<
    string,
    { status: 'inFlight' | 'dirty'; target: DiffReadTarget; at: number }
  >();
  const waitingFor = (key: string) => {
    const cur = state.get(key);
    return cur && Date.now() - cur.at < ANSWER_MS ? cur : undefined;
  };
  const post = (key: string, target: DiffReadTarget) => {
    state.set(key, { status: 'inFlight', target, at: Date.now() });
    send(target);
  };
  return {
    request(target) {
      const key = diffTabKey(target);
      const cur = waitingFor(key);
      if (!cur) return post(key, target);
      // Once a person asked, they hear about it when the read fails.
      if (cur.status === 'inFlight' || !target.auto) cur.target = target;
      cur.status = 'dirty';
    },
    ensure(target) {
      const key = diffTabKey(target);
      if (!waitingFor(key)) post(key, target);
    },
    settle(key) {
      const cur = state.get(key);
      if (!cur) return;
      if (cur.status === 'dirty') post(key, cur.target);
      else state.delete(key);
    },
  };
}

export function diffReadTargets(
  docs: readonly OpenDoc[],
  match: (doc: OpenDoc) => boolean,
): DiffReadTarget[] {
  const seen = new Set<string>();
  const out: DiffReadTarget[] = [];
  for (const d of docs) {
    if (d.kind !== 'diff' || !match(d)) continue;
    const key = diffTabKey(d);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d.diffScope ? { path: d.path, diffScope: d.diffScope } : { path: d.path });
  }
  return out;
}
