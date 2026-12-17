import { attentionSessions } from './attention';
import type { RequestView } from './conduit-mcp/request-types';
import type { NetworkState } from './contracts/network-state';
import type { RuntimeHealth } from './contracts/server-protocol';
import type { TrayCounts } from './contracts/tray-protocol';
import { runningSessions } from './quit-guard';
import type { SessionStateFields } from './session-icon';

export interface TrayNeeds {
  openRequests: readonly Pick<RequestView, 'session' | 'machine' | 'remote'>[];
  waitingAsks: number;
}

export interface RemoteTrayNeeds {
  muted: readonly string[];
  waitingAgents: number;
}

export function remoteTrayNeeds(state: NetworkState): RemoteTrayNeeds {
  const machines = new Map(state.machines.map((machine) => [machine.machine_id, machine.state]));
  const muted: string[] = [];
  let waitingAgents = 0;
  for (const link of state.links) {
    const status = machines.get(link.machineId);
    if (!status || link.trust !== 'own' || link.transport !== 'ssh') continue;
    if (link.alertsMuted) {
      muted.push(link.machineId);
      continue;
    }
    if ((status !== 'up' && status !== 'degraded') || !link.snapshot) continue;
    const requests = new Set(link.snapshot.requests.map((request) => request.sessionHandle));
    const unmatched = link.snapshot.sessions.filter(
      (session) =>
        session.status === 'running' &&
        (session.attention.attentionReason === 'blocked' ||
          session.attention.attentionReason === 'bell') &&
        (session.handle === null || !requests.has(session.handle)),
    ).length;
    const handleless = link.snapshot.requests.filter(
      (request) => request.sessionHandle === null,
    ).length;
    // Older snapshots and sessions without handles give us only a machine-level match.
    waitingAgents += Math.max(0, unmatched - handleless);
  }
  return { muted, waitingAgents };
}

// See docs/specs/archive/2026-11-03-tray-helper.md §5 and §8 (L7).
export function trayCounts<T extends SessionStateFields & { id: string }>(
  sessions: readonly T[],
  health: RuntimeHealth['state'],
  stopping: TrayCounts['stopping'],
  needs: TrayNeeds,
  remote?: RemoteTrayNeeds,
): TrayCounts {
  const running = runningSessions(sessions);
  const openRequests = needs.openRequests.filter(
    (request) =>
      !request.remote || (!request.remote.stale && !remote?.muted.includes(request.machine)),
  );
  // A session with an open request is already counted by it: an agent that asked and went idle
  // would otherwise read as two things needing you.
  const attention = attentionSessions(running).filter(
    (s) => !openRequests.some((r) => !r.remote && r.session === s.id),
  );
  const needsYou =
    openRequests.length + needs.waitingAsks + attention.length + (remote?.waitingAgents ?? 0);
  return { running: running.length, needsYou, health, stopping };
}
