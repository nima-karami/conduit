import type { Directory, SessionEntry } from '@conduit/protocol/network/directory';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import { sessionMachine } from './session-machine';

export interface RemoteSession {
  level: SessionEntry['access'];
  machine: string;
  owner: string;
  offline?: boolean;
}

export type RemoteOf = (id: string) => RemoteSession | undefined;
export function remoteSessionLookup(directory: Directory | null): RemoteOf {
  const machines = new Map(directory?.machines.map((m) => [m.id, m]));
  const people = new Map(directory?.people.map((p) => [p.id, p.name]));
  const sessions = new Map(directory?.sessions.map((s) => [qualify(s.machine, s.session), s]));
  return (sessionId) => {
    const at = split(sessionId);
    if (at.machine === null) return;
    const machine = machines.get(at.machine);
    // A session grant can be stronger than the machine grant. Ended sessions can drop out of the directory.
    const session = sessions.get(sessionId);
    const level =
      session?.access ?? (machine && machine.access !== 'locked' ? machine.access : 'view');
    const device = sessionMachine(machine, session);
    return {
      level,
      machine: device.name ?? 'another machine',
      owner: machine ? (people.get(machine.owner) ?? '') : '',
      offline: device.online === false,
    };
  };
}

export function controlReason(ids: readonly string[], remoteOf?: RemoteOf) {
  for (const id of ids) {
    const reason = sessionRestrictions(remoteOf?.(id)).control;
    if (reason) return reason;
  }
  return undefined;
}

export function closableSessionIds(ids: readonly string[], remoteOf?: RemoteOf): string[] {
  return ids.filter((id) => !sessionRestrictions(remoteOf?.(id)).control);
}

export function unavailable(title?: string) {
  return title ? { disabled: true, title } : {};
}

export function sessionRestrictions(remote?: RemoteSession) {
  const owner =
    remote && remote.level !== 'owner'
      ? `Only ${remote.owner || 'the owner'} can do this`
      : undefined;
  const control =
    remote?.level === 'view' ? `Ask ${remote.owner || 'the owner'} for Control` : undefined;
  const start =
    remote && remote.level !== 'owner' && remote.level !== 'control-start'
      ? `Ask ${remote.owner || 'the owner'} for Control and start`
      : undefined;
  const local = remote ? 'This action requires a file or session on this computer.' : undefined;
  return { owner, control, start, local };
}

export function closeLocation(remotes: readonly (RemoteSession | undefined)[]) {
  const names = new Set(
    remotes.map((r) =>
      !r
        ? 'this computer'
        : r.level === 'owner' || !r.owner
          ? r.machine
          : `${r.machine} (${r.owner})`,
    ),
  );
  return remotes.some(Boolean) ? ` on ${new Intl.ListFormat().format(names)}` : '';
}
