import { shouldConfirmClose } from '../src/close-decision';
import { MACHINES_STR } from './machines-strings';
// Remote sessions as the sidebar shows them: rows read from each ssh link's monitor snapshot,
// never local Sessions (plan CON-41 decisions 6–7).

import type { AgentNode } from '../src/agent-node';
import {
  AGENT_MANAGE_MIN_MINOR,
  type MonitorSession,
  type MonitorSnapshot,
} from '../src/contracts/link-protocol';
import type { MachineState } from '../src/contracts/machines';
import type { NetworkState } from '../src/contracts/network-state';
import { folderKey } from '../src/folder-key';
import type { Project, Session } from '../src/types';

export interface RemoteKey {
  machineId: string;
  sessionId: string;
}

export const remoteKeyId = (k: RemoteKey): string => `remote:${k.machineId}:${k.sessionId}`;

export interface RemoteSessionRow {
  key: RemoteKey;
  /** remoteKeyId(key): the tree navId and React key. */
  id: string;
  machineName: string;
  machineState: MachineState;
  protocolMinor?: number;
  session: MonitorSession;
  parentId: string | null;
}

/** The session's home and roots as folders to browse or ask about. A root equal to another by folder key shows once. */
export function remoteFolders(row: RemoteSessionRow): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of [row.session.home, ...row.session.roots]) {
    if (p === '') continue;
    const key = folderKey(p);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

export function remoteAgentLabel(agentId: string, agents?: MonitorSnapshot['agents']): string {
  return agents?.find(({ id }) => id === agentId)?.label ?? agentId;
}

export interface NewSessionMachineOption {
  id: string;
  name: string;
  unavailable?: 'Offline' | 'Update Conduit';
  agents: readonly { id: string; label: string }[];
}

export function remoteMachineChoices(network: NetworkState | null): NewSessionMachineOption[] {
  if (!network) return [];
  return network.machines
    .flatMap((machine): NewSessionMachineOption[] => {
      const link = network.links.find((entry) => entry.machineId === machine.machine_id);
      if (link?.trust !== 'own' || link.transport !== 'ssh') return [];
      return [
        {
          id: machine.machine_id,
          name: machine.machine,
          agents: link.snapshot?.agents ?? [],
          unavailable:
            machine.state !== 'up' && machine.state !== 'degraded'
              ? 'Offline'
              : (link.protocolMinor ?? 0) < AGENT_MANAGE_MIN_MINOR
                ? 'Update Conduit'
                : undefined,
        },
      ];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function remoteSessionRows(
  state: NetworkState,
  localSessions: readonly Pick<Session, 'id' | 'mcpHandle'>[],
): RemoteSessionRow[] {
  const machines = new Map(state.machines.map((m) => [m.machine_id, m]));
  const rows: RemoteSessionRow[] = [];
  const byHandle = new Map<string, Map<string, string>>();
  byHandle.set(
    state.machineId,
    new Map(localSessions.flatMap((s) => (s.mcpHandle ? [[s.mcpHandle, s.id]] : []))),
  );
  for (const link of state.links) {
    const machine = machines.get(link.machineId);
    if (!machine || link.transport !== 'ssh' || link.snapshot === null) continue;
    const handles = new Map<string, string>();
    byHandle.set(link.machineId, handles);
    for (const session of link.snapshot.sessions) {
      const key: RemoteKey = { machineId: link.machineId, sessionId: session.sessionId };
      const id = remoteKeyId(key);
      if (session.handle) handles.set(session.handle, id);
      rows.push({
        key,
        id,
        machineName: machine.machine,
        machineState: machine.state,
        protocolMinor: link.trust === 'own' ? link.protocolMinor : undefined,
        session,
        parentId: null,
      });
    }
  }

  for (const row of rows) {
    const opener = row.session.openedBy;
    if (opener)
      row.parentId =
        byHandle.get(opener.machineId ?? row.key.machineId)?.get(opener.handle) ?? null;
  }
  return rows.sort(
    (a, b) =>
      a.machineName.localeCompare(b.machineName) || a.session.label.localeCompare(b.session.label),
  );
}

export function remoteNode(row: RemoteSessionRow, spaces: readonly Project[]): AgentNode {
  const { session, machineState } = row;
  const sharedId = session.space?.sharedId;
  const projectId = sharedId
    ? spaces.find((space) => space.sharedIds?.includes(sharedId))?.id
    : undefined;
  return {
    id: row.id,
    name: session.label,
    projectId,
    home: session.home,
    roots: session.roots,
    status: session.status,
    createdAt: session.createdAt ?? 0,
    lastActiveAt: session.lastActiveAt ?? session.createdAt ?? 0,
    busy: session.presence === 'busy',
    attentionReason: session.attention.attentionReason,
    stuckReason: session.attention.stuckReason,
    completions: session.completions,
    statusText: session.statusText,
    blockedStatusText: session.statusText,
    finishedMessage: session.statusText,
    treeParentId: row.parentId,
    remote: {
      machineId: row.key.machineId,
      machineName: row.machineName,
      offline: machineState !== 'up' && machineState !== 'degraded',
    },
  };
}

export type MissingRemoteState = 'server' | 'offline' | 'removed' | 'ended';

export function missingRemoteState(
  key: RemoteKey,
  network: NetworkState | null,
  serverConnected: boolean,
): MissingRemoteState {
  if (!serverConnected || !network) return 'server';
  const machine = network.machines.find((item) => item.machine_id === key.machineId);
  if (!machine) return 'removed';
  const link = network.links.find((item) => item.machineId === key.machineId);
  if (
    (machine.state === 'up' || machine.state === 'degraded') &&
    (link?.state === 'up' || link?.state === 'degraded') &&
    link.snapshot &&
    !link.snapshot.sessions.some((session) => session.sessionId === key.sessionId)
  )
    return 'ended';
  return 'offline';
}

export function localCommandSession<T>(local: T, activeRemote: RemoteKey | null): T | null {
  return activeRemote ? null : local;
}

export function remoteCloseConfirmation(
  row: RemoteSessionRow,
  confirmEnabled: boolean,
  hasOpenEditors: boolean,
): string | null {
  return shouldConfirmClose({
    status: row.session.status,
    agentId: row.session.agent,
    hasOpenEditors,
    confirmEnabled,
  })
    ? MACHINES_STR.confirmCloseOn(row.session.label, row.machineName)
    : null;
}
