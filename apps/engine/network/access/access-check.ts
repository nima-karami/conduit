import type {
  AccessCheck,
  AccessDecision,
  AccessSnapshot,
  Level,
  Principal,
  RemoteAction,
  Resource,
} from '@conduit/protocol/network/access';
import { createSnapshotStore, type SnapshotSource } from './snapshot-store';

interface AccessSource extends SnapshotSource {
  remoteEnabled(): boolean;
  /** A setup terminal: a sign-in code is on its screen, so no grant and no agent reaches it. */
  ownersOnly(session: string): boolean;
  departureLimits?(person: string, session: string): ReadonlySet<string> | undefined;
  activeTask(who: Extract<Principal, { via: 'agent' }>, session: string): boolean;
}
const required = {
  list: 1,
  view: 1,
  'files.read': 1,
  'files.write': 2,
  'git.write': 2,
  type: 2,
  answer: 2,
  stop: 2,
  'session.edit': 2,
  'session.start': 3,
  'folders.browse': 3,
  'machine.settings': 4,
  message: 2,
  'task.report': 2,
  'task.cancel': 2,
  localhost: 2,
} satisfies Record<RemoteAction, number>;
const strength = { view: 1, control: 2, 'control-start': 3 } satisfies Record<Level, number>;
const denied: AccessDecision = { ok: false, error: 'no_access' };
const filtered: AccessDecision = { ok: true, files: 'filtered' };

function includes(snapshot: AccessSnapshot, grant: Resource, target: Resource) {
  if (grant.kind === 'machine') return grant.id === snapshot.engine && target.kind !== 'space';
  if (grant.kind === 'session')
    return (
      target.kind === 'session' &&
      grant.machine === snapshot.engine &&
      grant.session === target.session
    );
  return target.kind === 'space'
    ? target.id === grant.id
    : target.kind === 'session' &&
        snapshot.spaces.some((s) => s.id === grant.id && s.sessions.includes(target.session));
}

export function createAccessCheck(source: AccessSource): AccessCheck & {
  close(): void;
  ownerTimer(person: string, device: string): boolean | undefined;
  requireRevision(revision: number): boolean;
  refresh(): void;
  blocked(device: string): 'remote_off' | 'stale' | 'no_access' | null;
  revoked(device: string): boolean;
  /** Until it settles `revoked` is true for everybody, for want of a list. */
  revokedKnown: Promise<void>;
  /** Whether anything here is still theirs: a machine, a space or one session is enough. */
  reaches(who: Principal): boolean;
  /** Whether the person has access independent of any space. */
  sees(person: string, on: Resource): boolean;
} {
  const store = createSnapshotStore(source);
  function decide(
    who: Principal,
    action: RemoteAction,
    on: Resource,
    directOnly = false,
  ): AccessDecision {
    if (!source.remoteEnabled()) return { ok: false, error: 'remote_off' };
    const snapshot = store.read();
    if (!snapshot) return { ok: false, error: 'stale' };
    if (
      snapshot.revokedDevices.includes(who.device) ||
      snapshot.revokedDevices.includes(source.engine)
    )
      return denied;
    if (
      (on.kind === 'machine' && on.id !== source.engine) ||
      (on.kind === 'session' && on.machine !== source.engine)
    )
      return denied;
    if (
      on.kind === 'session' &&
      source.ownersOnly(on.session) &&
      (who.via !== 'client' || who.person !== source.owner)
    )
      return denied;
    const need = action === 'task.cancel' && on.kind === 'machine' ? 3 : required[action];
    if (need >= 3 && on.kind !== 'machine') return denied;
    if ((action === 'task.report' || action === 'task.cancel') && who.via !== 'agent')
      return denied;
    // A controller's identity never replaces the agent's certificate principal.
    if (who.person === source.owner) {
      if (!snapshot.ownDevices.includes(who.device)) return denied;
      return who.via === 'client' ? { ok: true, files: 'owner' } : filtered;
    }
    if (snapshot.ownDevices.includes(who.device) || action === 'machine.settings') return denied;
    const departure =
      on.kind === 'session' ? source.departureLimits?.(who.person, on.session) : undefined;
    // Routing has matched the exact stored task before giving a worker this return path.
    if (action === 'task.report') return on.kind === 'session' && !departure ? filtered : denied;
    if (
      !departure &&
      who.via === 'agent' &&
      action === 'message' &&
      on.kind === 'session' &&
      source.activeTask(who, on.session)
    )
      return filtered;
    if (
      !departure &&
      !directOnly &&
      who.via === 'client' &&
      need === 1 &&
      snapshot.spaces.some(
        (space) =>
          space.people.includes(who.person) &&
          (on.kind === 'space'
            ? on.id === space.id
            : on.kind === 'session' && space.sessions.includes(on.session)),
      )
    )
      return filtered;
    return snapshot.grants.some(
      (g) =>
        (!directOnly || g.on.kind !== 'space') &&
        g.to === who.person &&
        !departure?.has(`${g.id}:${g.at}`) &&
        (who.via === 'client' || g.agentsToo) &&
        strength[g.level] >= need &&
        includes(snapshot, g.on, on),
    )
      ? filtered
      : denied;
  }
  return {
    decide,
    ownerTimer(person, device) {
      const last = store.last();
      if (!last || person !== source.owner) return undefined;
      return (
        last.ownDevices.includes(device) &&
        !last.revokedDevices.includes(device) &&
        !last.revokedDevices.includes(source.engine)
      );
    },
    requireRevision: store.requireRevision,
    refresh: store.refresh,
    blocked(device) {
      if (!source.remoteEnabled()) return 'remote_off';
      const current = store.read();
      if (!current) return 'stale';
      return current.revokedDevices.includes(device) ||
        current.revokedDevices.includes(source.engine)
        ? 'no_access'
        : null;
    },
    // No device of theirs is named, and a revoked one never has an empty name.
    sees: (person, on) => decide({ person, device: '', via: 'client' }, 'view', on, true).ok,
    revokedKnown: store.first,
    revoked: (device) => store.read()?.revokedDevices.includes(device) ?? true,
    reaches(who) {
      const now = source.remoteEnabled() ? store.read() : null;
      if (!now || now.revokedDevices.some((id) => id === who.device || id === source.engine))
        return false;
      if (who.person === source.owner) return now.ownDevices.includes(who.device);
      const client = who.via === 'client';
      return (
        now.grants.some((g) => g.to === who.person && (client || g.agentsToo)) ||
        (client && now.spaces.some((space) => space.people.includes(who.person)))
      );
    },
    apply: store.apply,
    onChanged: store.onChanged,
    close: store.close,
  };
}
