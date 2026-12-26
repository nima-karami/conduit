import type { Directory } from '@conduit/protocol/network/directory';
import { split } from '@conduit/workspace/contracts/machine-id';
import { sessionMachine } from '../sessions/session-machine';
import type { NetworkStore } from './seams';

/** An absent or stale directory cannot settle whether an agent is gone. */
export function remoteTabState(
  sessionId: string,
  directory: Directory | null,
  status: ReturnType<NetworkStore['status']>,
): 'waiting' | 'ready' | 'gone' {
  const { machine, id } = split(sessionId);
  if (!machine) return 'gone';
  if (!directory || status !== 'online') return 'waiting';
  const host = directory.machines.find((entry) => entry.id === machine);
  const agent = directory.sessions.find(
    (entry) => entry.machine === machine && entry.session === id,
  );
  const open = host && host.access !== 'locked' ? host : undefined;
  if (!agent && !open) return 'gone';
  if (sessionMachine(host, agent).online !== true || open?.remoteAccess === false) return 'waiting';
  if (!agent) return directory.omittedSessions ? 'waiting' : 'gone';
  return 'ready';
}

export function remoteTabName(sessionId: string, directory: Directory | null) {
  const { machine, id } = split(sessionId);
  return sessionMachine(
    directory?.machines.find((entry) => entry.id === machine),
    directory?.sessions.find((entry) => entry.machine === machine && entry.session === id),
  ).name;
}
