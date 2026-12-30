import { applySnooze, pruneSnoozed, type SnoozeMap } from '@conduit/workspace/attention';
import type { QuietState } from '@conduit/workspace/conduit-mcp/ui-types';
import type { Session } from '@conduit/workspace/types';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { snooze as snoozeAgent } from '../attention/mark-state';
import { getWindowSnoozes, subscribeWindowSnoozes } from '../attention/window-snooze';

/**
 * Snooze (conductor decision D16). The owner's machine keeps it (`quiet`, plan
 * 2026-12-28-bell-and-messages); for an older machine it stays in this window. Applied to the session
 * list ONCE, above both the sessions rail and the topbar's aggregate chip, so a snoozed session
 * disappears from both together.
 */
export function useSnooze(
  sessions: Session[],
  quiet: QuietState | undefined,
): {
  sessions: Session[];
  snooze: (id: string) => void;
  /** Every agent snoozed, for how it is shown. */
  snoozed: SnoozeMap;
  /**
   * Only those this window keeps. What a machine keeps is judged from its `quiet` where the counts are
   * made, which leaves what is asked of the owner in sight.
   */
  here: SnoozeMap;
} {
  const here = useSyncExternalStore(subscribeWindowSnoozes, getWindowSnoozes, getWindowSnoozes);
  const there = quiet?.sessions;
  const snoozed = useMemo(() => {
    const kept = Object.entries(there ?? {}).flatMap(([id, until]) =>
      typeof until === 'number' ? [[id, until] as const] : [],
    );
    return kept.length > 0 ? new Map([...here, ...kept]) : here;
  }, [here, there]);

  const snooze = useCallback((id: string) => snoozeAgent({ sessionId: id }), []);

  // Prune here too: the visible list must never be one render behind the timer.
  const visible = useMemo(() => {
    const now = Date.now();
    return applySnooze(sessions, pruneSnoozed(snoozed, now), now);
  }, [sessions, snoozed]);

  return { sessions: visible, snooze, snoozed, here };
}
