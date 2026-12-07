import { guestAttachmentsBlockedAtHome } from '../../src/conduit-mcp/attachments';
import { GUEST_DIRECTORY_MAX, GUEST_LABEL_MAX } from '../../src/contracts/link-protocol';
import type {
  GuestAccessLevel,
  GuestAccessView,
  GuestSessionAccessRow,
  GuestSessionLevel,
  GuestShareView,
} from '../../src/contracts/network-state';
import { stripUnprintable } from '../../src/network/addresses';
import {
  effectiveGuestLevel,
  GUEST_SESSION_ROW_MAX,
  GUEST_SPACE_GRANT_MAX,
} from '../../src/network/guest-access';
import type { GuestLinkRecord } from '../../src/network/link-file';
import { RpcFault } from '../transport/pipe';
import type { AuditSink } from './audit-log';
import type { LinkStore } from './link-store';
import type { LocalMonitorSession, MonitorSource } from './monitor-publisher';

type Rules = Pick<GuestLinkRecord, 'shares' | 'spaceGrants'>;
type LocalSessions = ReadonlyMap<string, LocalMonitorSession>;

function effective(link: Rules, session: LocalMonitorSession | undefined) {
  const row = session && link.shares.find(({ sessionId }) => sessionId === session.sessionId);
  const space = session?.spaceId
    ? link.spaceGrants.find(({ spaceId }) => spaceId === session.spaceId)
    : undefined;
  const level = effectiveGuestLevel(row, space);
  const label =
    row?.label ??
    (stripUnprintable(session?.label ?? '')
      .trim()
      .slice(0, GUEST_LABEL_MAX) ||
      session?.handle ||
      'Agent');
  return { level, label, viaSpace: !!space && (!row || row.level === 'inherit') };
}

export function createGuestAccess(deps: {
  store: LinkStore;
  monitor: MonitorSource;
  audit: AuditSink;
  now(): number;
  changed(machineId: string): void;
  logError(error: unknown): void;
}) {
  const { store, monitor } = deps;
  const sessions = () => new Map(monitor.sessions().map((s) => [s.sessionId, s]));
  let previousSessions: LocalSessions | null = null;
  // If a membership change reaches us while the link file is unwritable, keep invalidation
  // pending and refuse those return paths until the same generations are committed.
  const pending = new Map<string, Set<string>>();

  function audit(
    kind: 'share.add' | 'share.remove',
    link: GuestLinkRecord,
    sessionId: string,
    viaSpace: boolean,
  ) {
    deps.audit.record({
      kind,
      peer: link.machineId,
      peerName: link.name,
      detail: { sessionId, ...(viaSpace ? { via: 'space' } : {}) },
    });
  }

  function edit(
    link: GuestLinkRecord,
    next: Rules,
    before: LocalSessions,
    after: LocalSessions,
    localChange = false,
  ): boolean {
    let viewChanged = before.size !== after.size;
    const removed = new Set<string>();
    const added: { sessionId: string; viaSpace: boolean }[] = [];
    for (const [sessionId, session] of before) {
      const nextSession = after.get(sessionId);
      const previous = effective(link, session);
      const updated = effective(next, nextSession);
      viewChanged ||=
        !nextSession || previous.level !== updated.level || previous.label !== updated.label;
      if (previous.level !== 'none' && updated.level === 'none') removed.add(sessionId);
    }
    for (const [sessionId, session] of after) {
      const { level, viaSpace } = effective(next, session);
      if (level !== 'none' && effective(link, before.get(sessionId)).level === 'none')
        added.push({ sessionId, viaSpace });
    }
    const stillPending = pending.get(link.linkId) ?? new Set<string>();
    // Startup can prune session rows whose sessions were removed before the network started.
    for (const row of link.shares) {
      if (!after.has(row.sessionId) && (row.level === 'message' || row.level === 'tasks'))
        removed.add(row.sessionId);
    }
    const invalidate = new Set([...stillPending, ...removed]);
    const changed = next.shares !== link.shares || next.spaceGrants !== link.spaceGrants;
    if (changed || invalidate.size > 0) {
      try {
        store.setGuestAccess(link.machineId, next.shares, next.spaceGrants, invalidate);
        pending.delete(link.linkId);
      } catch (error) {
        if (!localChange) throw error;
        pending.set(link.linkId, invalidate);
        deps.logError(error);
      }
    }
    for (const sessionId of removed)
      audit('share.remove', link, sessionId, effective(link, before.get(sessionId)).viaSpace);
    for (const { sessionId, viaSpace } of added) audit('share.add', link, sessionId, viaSpace);
    return changed || viewChanged || invalidate.size > 0 || added.length > 0;
  }

  function updateRow(link: GuestLinkRecord, current: LocalSessions, row: GuestSessionAccessRow) {
    const shares = link.shares.filter(({ sessionId }) => sessionId !== row.sessionId);
    if (row.level !== 'inherit' || row.label !== null) shares.push(row);
    if (shares.length > GUEST_SESSION_ROW_MAX && shares.length > link.shares.length)
      throw new RpcFault('unavailable', 'This guest has too many session access rows');
    edit(link, { shares, spaceGrants: link.spaceGrants }, current, current);
    deps.changed(link.machineId);
  }

  function requireSession(current: LocalSessions, sessionId: string) {
    if (!current.has(sessionId)) throw new RpcFault('not_found', 'No such local session');
  }

  function shareViews(link: GuestLinkRecord): GuestShareView[] {
    return [...sessions().values()].flatMap((session) => {
      const { level, label } = effective(link, session);
      return level === 'none' || pending.get(link.linkId)?.has(session.sessionId)
        ? []
        : [
            {
              linkId: link.linkId,
              sessionId: session.sessionId,
              label,
              tasks: level === 'tasks',
              createdAt: link.createdAt,
            },
          ];
    });
  }

  return {
    view(link: GuestLinkRecord | null): GuestAccessView {
      const local = [...sessions()];
      return {
        guestAttachmentsBlockedAtHome: Object.fromEntries(
          local.map(([id, session]) => [id, guestAttachmentsBlockedAtHome(session.home)]),
        ),
        sessionRows: link?.shares ?? [],
        spaceGrants: link?.spaceGrants ?? [],
        effectiveLevels: Object.fromEntries(
          local.map(([id, session]) => [
            id,
            link && !pending.get(link.linkId)?.has(id) ? effective(link, session).level : 'none',
          ]),
        ),
      };
    },
    shareViews,
    directory(link: GuestLinkRecord) {
      return [...sessions().values()]
        .flatMap((session) => {
          const { handle } = session;
          const { level, label } = effective(link, session);
          return handle !== null &&
            handle !== 'you' &&
            level !== 'none' &&
            !pending.get(link.linkId)?.has(session.sessionId)
            ? [{ handle, label, tasks: level === 'tasks' }]
            : [];
        })
        .slice(0, GUEST_DIRECTORY_MAX);
    },
    share(link: GuestLinkRecord, sessionId: string) {
      if (pending.get(link.linkId)?.has(sessionId)) return undefined;
      const { level } = effective(link, sessions().get(sessionId));
      return level === 'none' ? undefined : { tasks: level === 'tasks' };
    },
    generation(link: GuestLinkRecord, sessionId: string): number | undefined {
      if (pending.get(link.linkId)?.has(sessionId)) return undefined;
      return Object.hasOwn(link.guestShareGeneration, sessionId)
        ? link.guestShareGeneration[sessionId]
        : 0;
    },
    reconcile() {
      const current = sessions();
      const before = previousSessions ?? current;
      previousSessions = current;
      if (!store.status('guest').known) return false;
      const spaces = monitor.spaceIds?.();
      let changed = false;
      for (const link of store.links()) {
        if (link.trust !== 'guest') continue;
        const shares = link.shares.filter(({ sessionId }) => current.has(sessionId));
        const spaceGrants = spaces
          ? link.spaceGrants.filter(({ spaceId }) => spaces.has(spaceId))
          : link.spaceGrants;
        changed =
          edit(
            link,
            {
              shares: shares.length === link.shares.length ? link.shares : shares,
              spaceGrants:
                spaceGrants.length === link.spaceGrants.length ? link.spaceGrants : spaceGrants,
            },
            before,
            current,
            true,
          ) || changed;
      }
      return changed;
    },
    suspend(link: GuestLinkRecord) {
      const current = sessions();
      const ids = [...current.values()]
        .filter((session) => effective(link, session).level !== 'none')
        .map(({ sessionId }) => sessionId);
      if (ids.length > 0) store.setGuestAccess(link.machineId, link.shares, link.spaceGrants, ids);
    },
    revoked(link: GuestLinkRecord) {
      pending.delete(link.linkId);
      for (const [id, session] of sessions()) {
        const { level, viaSpace } = effective(link, session);
        if (level !== 'none') audit('share.remove', link, id, viaSpace);
      }
    },
    setSessionLevel(link: GuestLinkRecord, sessionId: string, level: GuestSessionLevel) {
      const current = sessions();
      requireSession(current, sessionId);
      const row = link.shares.find((s) => s.sessionId === sessionId);
      updateRow(link, current, { sessionId, level, label: row?.label ?? null });
    },
    setLabel(link: GuestLinkRecord, sessionId: string, label: string | null) {
      const current = sessions();
      requireSession(current, sessionId);
      const row = link.shares.find((s) => s.sessionId === sessionId);
      updateRow(link, current, { sessionId, level: row?.level ?? 'inherit', label });
    },
    setSpaceLevel(link: GuestLinkRecord, spaceId: string, level: GuestAccessLevel) {
      const current = sessions();
      const spaceGrants = link.spaceGrants.filter((s) => s.spaceId !== spaceId);
      const shares =
        level === 'none'
          ? link.shares.filter(({ sessionId }) => current.get(sessionId)?.spaceId !== spaceId)
          : link.shares;
      if (level !== 'none') {
        if (!monitor.spaceIds?.().has(spaceId)) throw new RpcFault('not_found', 'No such space');
        if (spaceGrants.length >= GUEST_SPACE_GRANT_MAX)
          throw new RpcFault('unavailable', 'This guest has too many space grants');
        const previous = link.spaceGrants.find((grant) => grant.spaceId === spaceId);
        spaceGrants.push({
          spaceId,
          tasks: level === 'tasks',
          createdAt: previous?.createdAt ?? new Date(deps.now()).toISOString(),
        });
      }
      edit(link, { shares, spaceGrants }, current, current);
      deps.changed(link.machineId);
    },
    addLegacy(link: GuestLinkRecord, input: Omit<GuestShareView, 'createdAt'>): GuestShareView {
      const current = sessions();
      requireSession(current, input.sessionId);
      updateRow(link, current, {
        sessionId: input.sessionId,
        level: input.tasks ? 'tasks' : 'message',
        label: input.label,
      });
      return { ...input, createdAt: link.createdAt };
    },
    removeLegacy(link: GuestLinkRecord, sessionId: string) {
      const current = sessions();
      const session = current.get(sessionId);
      if (!session) return;
      const fallback = effective({ shares: [], spaceGrants: link.spaceGrants }, session);
      updateRow(link, current, {
        sessionId,
        level: fallback.level === 'none' ? 'inherit' : 'none',
        label: null,
      });
    },
  };
}
