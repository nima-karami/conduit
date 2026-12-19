import type { NetworkState } from '../src/contracts/network-state';
import type { RuntimeHealth } from '../src/contracts/server-protocol';
import { TRAY_LIMITS, type TrayCounts } from '../src/contracts/tray-protocol';
import type { SessionStateFields } from '../src/session-icon';
import {
  type RemoteTrayNeeds,
  remoteTrayNeeds,
  type TrayNeeds,
  trayCounts,
} from '../src/tray-counts';
import type { ServerLifecycleState } from './server-lifecycle';

export interface NeedsCounts {
  sessions(list: readonly (SessionStateFields & { id: string })[]): void;
  needs(state: { requests: { open: TrayNeeds['openRequests'] }; waitingAsks: number }): void;
  network(state: NetworkState): void;
  health(state: RuntimeHealth['state']): void;
  connection(state: ServerLifecycleState['state']): void;
  dispose(): void;
}

const same = (a: TrayCounts, b: TrayCounts) =>
  a.running === b.running && a.needsYou === b.needsYou && a.health === b.health;

/**
 * The counts the Dock and the status icon show, from events main already receives (mac-app spec
 * §5). Zeros would claim that no agent is running, so they always come with a health that says why.
 */
export function createNeedsCounts(d: {
  publish(counts: TrayCounts): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}): NeedsCounts {
  let published: TrayCounts = { running: 0, needsYou: 0, health: 'starting', stopping: null };
  let sessions: Parameters<NeedsCounts['sessions']>[0] | null = null;
  let needs: TrayNeeds | null = null;
  let health: RuntimeHealth['state'] | null = null;
  let remote: RemoteTrayNeeds | undefined;
  let timer: unknown = null;
  let disposed = false;

  const current = () =>
    sessions && needs && health ? trayCounts(sessions, health, null, needs, remote) : null;
  const publish = (next: TrayCounts | null) => {
    if (timer !== null) d.clearTimer(timer);
    timer = null;
    if (disposed || !next || same(next, published)) return;
    published = next;
    d.publish(next);
  };
  const changed = () => {
    if (disposed) return;
    timer ??= d.setTimer(() => publish(current()), TRAY_LIMITS.countsCoalesceMs);
  };

  d.publish(published);
  return {
    sessions(list) {
      sessions = list;
      changed();
    },
    needs(state) {
      needs = { openRequests: state.requests.open, waitingAsks: state.waitingAsks };
      changed();
    },
    network(state) {
      remote = remoteTrayNeeds(state);
      changed();
    },
    health(state) {
      health = state;
      changed();
    },
    connection(state) {
      // Counts resume with the snapshot that follows a connect.
      if (state === 'connected') return;
      const last = current() ?? published;
      if (state === 'connecting' && last.health === 'starting') return;
      sessions = null;
      needs = null;
      health = null;
      publish({ ...last, health: 'unavailable' });
    },
    dispose() {
      disposed = true;
      publish(null);
    },
  };
}
