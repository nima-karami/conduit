import type { QuietState, QuietUntil } from '@conduit/workspace/conduit-mcp/ui-types';
import { QUIET_MAX_MS, readQuietThere } from '@conduit/workspace/contracts/attention';
import { split } from '@conduit/workspace/contracts/machine-id';
import { wakeIn } from '@conduit/workspace/network/agent-alerts';

interface Deps {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  changed(sessions: QuietState['sessions']): void;
}

type Report = NonNullable<ReturnType<typeof readQuietThere>>;

/**
 * What the windows heard is quiet on other machines, as one answer. A need stays in sight unless
 * every window that hears its machine says it is quiet.
 */
export function createQuietThere(d: Deps) {
  const windows = new Map<number, Report>();
  let told = '{}';
  let timer: unknown;

  const update = () => {
    const now = d.now();
    const live = (until: QuietUntil | undefined) =>
      until !== undefined && (until === 'muted' || (until > now && until <= now + QUIET_MAX_MS));
    const merged: Record<string, QuietUntil> = {};
    for (const key of new Set([...windows.values()].flatMap((w) => [...w.sessions.keys()]))) {
      const machine = split(key).machine as string;
      const said = [...windows.values()]
        .filter((w) => w.machines.has(machine))
        .map((w) => w.sessions.get(key));
      if (!said.every(live)) continue;
      const ends = said.filter((until) => typeof until === 'number');
      merged[key] = ends.length ? Math.min(...ends) : 'muted';
    }
    d.clearTimer(timer);
    const ends = Object.values(merged).filter((until) => typeof until === 'number');
    if (ends.length) timer = d.setTimer(update, wakeIn(Math.min(...ends), now));
    const next = JSON.stringify(merged);
    if (next === told) return;
    told = next;
    d.changed(merged);
  };

  return {
    report(windowId: number, message: unknown) {
      const report = readQuietThere(message);
      if (!report) return;
      windows.set(windowId, report);
      update();
    },
    drop(windowId: number) {
      if (windows.delete(windowId)) update();
    },
  };
}
