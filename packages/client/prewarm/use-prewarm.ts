import { split } from '@conduit/workspace/contracts/machine-id';
import { awaited } from '@conduit/workspace/contracts/no-answer';
import type { ReadTreeRequest, ReadTreeResult } from '@conduit/workspace/contracts/read-tree';
import type { Session } from '@conduit/workspace/types';
import { useEffect, useRef } from 'react';
import {
  callsOn,
  post,
  subscribe,
  subscribeAccessLoss,
  subscribeAsked,
  subscribeSessionLoss,
} from '../bridge';
import { createPrewarm, type Prewarm } from './prewarm';
import { foldersOf } from './session-folders';
import type { TreeStore } from './tree-store';
import { TREE_BYTES } from './warm-trees';

function readTree(request: ReadTreeRequest): Promise<ReadTreeResult | null> {
  const { machine, id } = split(request.path);
  return callsOn(machine).readTree({ ...request, path: id });
}

/** Reads ahead for these sessions, the focused one first. See docs/specs/2026-12-26-session-prewarm.md. */
export function usePrewarm(
  trees: TreeStore,
  sessions: readonly Session[],
  { phone, openFile }: { phone: boolean; openFile?: string },
) {
  const prewarm = useRef<Prewarm>(null);
  const projectBytes = phone ? TREE_BYTES.phone : TREE_BYTES.full;
  // Before the effect that shows sessions, which needs it.
  useEffect(() => {
    const made = createPrewarm({
      trees,
      projectBytes,
      readTree,
      readDir: (path) => post({ type: 'readDir', path, auto: true }),
      hidden: () => document.visibilityState === 'hidden',
    });
    prewarm.current = made;
    const stops = [
      subscribe((msg) => {
        if (msg.type === 'term:data') made.output(msg.sessionId);
        else if (msg.type === 'fsChanged') made.fsChanged(msg.folders, msg.dirs);
        const answer = awaited(msg);
        if (answer) made.answered(answer);
      }),
      subscribeAsked(made.asked),
      subscribeAccessLoss((machine) => made.leave((root) => split(root).machine === machine)),
      subscribeSessionLoss((id) => made.lost(id)),
    ];
    document.addEventListener('visibilitychange', made.pump);
    return () => {
      document.removeEventListener('visibilitychange', made.pump);
      for (const stop of stops) stop();
      made.dispose();
      prewarm.current = null;
    };
  }, [trees, projectBytes]);

  const shown = JSON.stringify(
    sessions.map((session, at) => ({
      id: session.id,
      folders: foldersOf(session),
      live: session.status === 'running',
      ...(at === 0 && openFile && { openFile }),
    })),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new `prewarm` has to hear them again
  useEffect(() => prewarm.current?.show(JSON.parse(shown)), [shown, trees, projectBytes]);
}
