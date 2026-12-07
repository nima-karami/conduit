import { homedir } from 'node:os';
import { guestAttachmentsBlockedAtHome } from '../../src/conduit-mcp/attachments';
import { GUEST_DIRECTORY_MAX, GUEST_LABEL_MAX } from '../../src/contracts/link-protocol';
import type {
  GuestAccessLevel,
  GuestAccessView,
  GuestSessionAccessRow,
  GuestSessionLevel,
} from '../../src/contracts/network-state';
import { stripUnprintable } from '../../src/network/addresses';
import {
  effectiveGuestLevel,
  GUEST_SESSION_ROW_MAX,
  GUEST_SPACE_GRANT_MAX,
} from '../../src/network/guest-access';
import type { GuestLinkRecord } from '../../src/network/link-file';
import { realPathLeaf } from '../../src/path-guard';
import { RpcFault } from '../transport/pipe';
import type { AuditSink } from './audit-log';
import type { LinkStore } from './link-store';
import type { LocalMonitorSession, MonitorSource } from './monitor-publisher';

type Rules = Pick<GuestLinkRecord, 'shares' | 'spaceGrants'>;
type LocalSessions = ReadonlyMap<string, LocalMonitorSession>;
const isGrant = ({ level }: GuestSessionAccessRow) => level === 'message' || level === 'tasks';
const levelRank = { none: 0, message: 1, tasks: 2 } as const;
const hasSpaceGrant = (grants: Rules['spaceGrants'], spaceId: string | null) =>
  grants.some((grant) => grant.spaceId === spaceId);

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
  retry(): void;
}) {
  const { store, monitor } = deps;
  const sessions = () => new Map(monitor.sessions().map((s) => [s.sessionId, s]));
  let previousSessions: LocalSessions | null = null;
  // If a membership change reaches us while the link file is unwritable, keep invalidation
  // pending and refuse those return paths until the same generations are committed.
  const pending = new Map<string, Set<string>>();
  const deletedSpaces = new Set<string>();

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
    const active = new Set<string>();
    for (const [sessionId, session] of after) {
      if (effective(next, session).level !== 'none') active.add(sessionId);
    }
    for (const [sessionId, session] of before) {
      const nextSession = after.get(sessionId);
      const previous = effective(link, session);
      const updated = effective(next, nextSession);
      viewChanged ||=
        !nextSession || previous.level !== updated.level || previous.label !== updated.label;
    }
    const saved = new Set(link.guestEffectiveSessionIds);
    const unshared = new Set([...saved].filter((id) => !active.has(id)));
    const added = [...active].filter((id) => !saved.has(id));
    const invalidate = new Set([...(pending.get(link.linkId) ?? []), ...unshared]);
    const changed = next.shares !== link.shares || next.spaceGrants !== link.spaceGrants;
    if (changed || invalidate.size > 0 || added.length > 0 || pending.has(link.linkId)) {
      try {
        store.setGuestAccess(
          link.machineId,
          next.shares,
          next.spaceGrants,
          [...active],
          invalidate,
        );
        pending.delete(link.linkId);
      } catch (error) {
        if (!localChange) throw error;
        pending.set(link.linkId, invalidate);
        deps.logError(error);
        deps.retry();
        return true;
      }
    }
    for (const id of invalidate)
      audit('share.remove', link, id, effective(link, before.get(id)).viaSpace);
    for (const id of added) audit('share.add', link, id, effective(next, after.get(id)).viaSpace);
    return changed || viewChanged || invalidate.size > 0 || added.length > 0;
  }

  function updateRow(link: GuestLinkRecord, current: LocalSessions, row: GuestSessionAccessRow) {
    const session = current.get(row.sessionId);
    if (row.level === 'none' && !hasSpaceGrant(link.spaceGrants, session?.spaceId ?? null))
      row = { ...row, level: 'inherit' };
    const old = link.shares.find(({ sessionId }) => sessionId === row.sessionId);
    const shares = link.shares.filter(({ sessionId }) => sessionId !== row.sessionId);
    if (row.level !== 'inherit' || row.label !== null) shares.push(row);
    const next = { shares, spaceGrants: link.spaceGrants };
    if (
      isGrant(row) &&
      (!old || !isGrant(old)) &&
      levelRank[effective(next, session).level] > levelRank[effective(link, session).level] &&
      shares.filter(isGrant).length > GUEST_SESSION_ROW_MAX
    )
      throw new RpcFault('unavailable', 'This guest has too many session access rows');
    edit(link, next, current, current);
    deps.changed(link.machineId);
  }

  function requireSession(current: LocalSessions, sessionId: string) {
    if (!current.has(sessionId)) throw new RpcFault('not_found', 'No such local session');
  }

  function isPublished(link: GuestLinkRecord, sessionId: string): boolean {
    return (
      link.guestEffectiveSessionIds.includes(sessionId) && !pending.get(link.linkId)?.has(sessionId)
    );
  }

  return {
    views(links: readonly GuestLinkRecord[], mayGain = (_link: GuestLinkRecord) => true) {
      const byLinkId = new Map<string, GuestAccessView>();
      const gains = new Map<string, Map<string, Set<string>>>();
      if (links.length === 0) return { byLinkId, moveAccessGains: {} };
      const local = [...sessions()];
      const realUserHome = realPathLeaf(homedir());
      const homeAttachmentBlocks = Object.fromEntries(
        local.map(([id, session]) => [
          id,
          guestAttachmentsBlockedAtHome(session.home, realUserHome),
        ]),
      );
      for (const link of links) {
        const effectiveLevels = Object.fromEntries(
          local.map(([id, session]) => [
            id,
            isPublished(link, id) ? effective(link, session).level : 'none',
          ]),
        );
        byLinkId.set(link.linkId, {
          guestAttachmentsBlockedAtHome: homeAttachmentBlocks,
          sessionRows: link.shares,
          spaceLevels: Object.fromEntries(
            link.spaceGrants.map(({ spaceId, tasks }) => [spaceId, tasks ? 'tasks' : 'message']),
          ),
          effectiveLevels,
        });
        if (!mayGain(link)) continue;
        for (const [id, session] of local) {
          if (effective(link, session).level !== 'none') continue;
          for (const { spaceId } of link.spaceGrants) {
            if (
              spaceId === session.spaceId ||
              effective(link, { ...session, spaceId }).level === 'none'
            )
              continue;
            const destinations = gains.get(id) ?? new Map<string, Set<string>>();
            const names = destinations.get(spaceId) ?? new Set<string>();
            names.add(link.name);
            destinations.set(spaceId, names);
            gains.set(id, destinations);
          }
        }
      }
      const moveAccessGains = Object.fromEntries(
        [...gains].map(([id, destinations]) => [
          id,
          Object.fromEntries([...destinations].map(([spaceId, names]) => [spaceId, [...names]])),
        ]),
      );
      return { byLinkId, moveAccessGains };
    },
    directory(link: GuestLinkRecord) {
      return [...sessions().values()]
        .flatMap((session) => {
          const { handle } = session;
          const { level, label } = effective(link, session);
          return handle !== null &&
            handle !== 'you' &&
            level !== 'none' &&
            isPublished(link, session.sessionId)
            ? [{ handle, label, tasks: level === 'tasks' }]
            : [];
        })
        .slice(0, GUEST_DIRECTORY_MAX);
    },
    share(link: GuestLinkRecord, sessionId: string) {
      if (!isPublished(link, sessionId)) return undefined;
      const { level } = effective(link, sessions().get(sessionId));
      return level === 'none' ? undefined : { tasks: level === 'tasks' };
    },
    generation(link: GuestLinkRecord, sessionId: string): number | undefined {
      if (pending.get(link.linkId)?.has(sessionId)) return undefined;
      return Object.hasOwn(link.guestShareGeneration, sessionId)
        ? link.guestShareGeneration[sessionId]
        : 0;
    },
    reconcile(deletedSpaceId?: string) {
      if (deletedSpaceId !== undefined) deletedSpaces.add(deletedSpaceId);
      if (!store.status('guest').known) return false;
      const current = sessions();
      const before = previousSessions ?? current;
      previousSessions = current;
      const spaces = monitor.spaceIds();
      let changed = false;
      for (const link of store.links()) {
        if (link.trust !== 'guest') continue;
        const spaceGrants = link.spaceGrants.filter(
          ({ spaceId }) => !deletedSpaces.has(spaceId) && (spaces === null || spaces.has(spaceId)),
        );
        const shares = link.shares.flatMap((row) => {
          const session = current.get(row.sessionId);
          if (!session) return [];
          if (row.level !== 'none' || hasSpaceGrant(spaceGrants, session.spaceId)) return [row];
          return row.label === null ? [] : [{ ...row, level: 'inherit' as const }];
        });
        changed =
          edit(
            link,
            {
              shares:
                shares.length === link.shares.length &&
                shares.every((row, i) => row === link.shares[i])
                  ? link.shares
                  : shares,
              spaceGrants:
                spaceGrants.length === link.spaceGrants.length ? link.spaceGrants : spaceGrants,
            },
            before,
            current,
            true,
          ) || changed;
      }
      if (pending.size === 0) deletedSpaces.clear();
      return changed;
    },
    suspend(link: GuestLinkRecord) {
      const current = sessions();
      const ids = [...current.values()]
        .filter((session) => effective(link, session).level !== 'none')
        .map(({ sessionId }) => sessionId);
      if (ids.length > 0)
        store.setGuestAccess(
          link.machineId,
          link.shares,
          link.spaceGrants,
          link.guestEffectiveSessionIds,
          ids,
        );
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
        if (!monitor.spaceIds()?.has(spaceId)) throw new RpcFault('not_found', 'No such space');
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
  };
}
