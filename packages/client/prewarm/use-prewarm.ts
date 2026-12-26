import type { Session } from '@conduit/workspace/types';
import { useEffect, useRef } from 'react';
import { onDemand } from '../on-demand';
import { currentWindowSize } from '../shell/window-size';
import type { SessionSnapshots } from '../source-control/changes-view-model';
import { useStableCallback } from '../use-stable-callback';
import type { ReadAhead, ReadAheadView } from './read-ahead';
import { foldersOf } from './session-folders';

/** Comes with the Editor's code: nothing is kept or read ahead for the Dashboard. */
export const readAhead = onDemand(() =>
  import('./read-ahead').then((m) => m.createReadAhead(currentWindowSize() === 'phone')),
);

/** Reads ahead for these sessions, the focused one first. */
export function usePrewarm(
  ahead: ReadAhead | null,
  sessions: readonly Session[],
  view: {
    openFile?: string;
    snapshots: SessionSnapshots;
    onDiff: ReadAheadView['onDiff'];
  },
) {
  const { openFile, snapshots } = view;
  const running = useRef<ReturnType<ReadAhead['start']>>(null);
  const current = useStableCallback(() => snapshots);
  const onDiff = useStableCallback(view.onDiff);
  // Before the effect that shows sessions, which needs it.
  useEffect(() => {
    if (!ahead) return;
    const started = ahead.start({ snapshots: current, onDiff });
    running.current = started;
    return () => {
      running.current = null;
      started.stop();
    };
  }, [ahead, current, onDiff]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what to read comes from the snapshots
  useEffect(() => running.current?.pump(), [snapshots]);

  const shown = JSON.stringify(
    sessions.map((session, at) => ({
      id: session.id,
      folders: foldersOf(session),
      live: session.status === 'running',
      ...(at === 0 && openFile && { openFile }),
    })),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: it has to hear them once it is here
  useEffect(() => running.current?.show(JSON.parse(shown)), [shown, ahead]);
}
