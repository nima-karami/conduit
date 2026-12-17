import { homedir } from 'node:os';
import { guestAttachmentsBlockedAtHome } from '../../src/conduit-mcp/attachments';
import { GUEST_DIRECTORY_MAX, GUEST_LABEL_MAX } from '../../src/contracts/link-protocol';
import {
  type GuestAccessLevel,
  type GuestAccessView,
  type GuestSessionAccessRow,
  type GuestSessionLevel,
  LINKS_MOVE_UNAVAILABLE_MESSAGE,
} from '../../src/contracts/network-state';
import { stripUnprintable } from '../../src/network/addresses';
import {
  effectiveGuestLevel,
  GUEST_SESSION_FILE_MAX,
  GUEST_SESSION_ROW_MAX,
  GUEST_SPACE_GRANT_MAX,
} from '../../src/network/guest-access';
import type { GuestLinkRecord } from '../../src/network/link-file';
import { backoffMs } from '../../src/network/link-state';
import { realPathLeaf } from '../../src/path-guard';
import type { MoveAccessGain, ProjectMoveRefusal } from '../../src/protocol';
import { RpcFault } from '../transport/pipe';
import type { AuditSink } from './audit-log';
import { GUEST_LINK_BACKUP_HINT, type LinkStore } from './link-store';
import type { LocalMonitorSession, MonitorSource } from './monitor-publisher';

type Rules = Pick<GuestLinkRecord, 'shares' | 'spaceGrants'>;
type LocalSessions = ReadonlyMap<string, LocalMonitorSession>;
const isGrant = ({ level }: GuestSessionAccessRow) => level === 'message' || level === 'tasks';
const levelRank = { none: 0, message: 1, tasks: 2 } as const;
const hasSpaceGrant = (grants: Rules['spaceGrants'], spaceId: string | null) =>
  grants.some((grant) => grant.spaceId === spaceId);

function sameRules(before: Rules, after: Rules): boolean {
  return (
    before.shares.length === after.shares.length &&
    before.spaceGrants.length === after.spaceGrants.length &&
    before.shares.every((row, i) => {
      const next = after.shares[i];
      return (
        row.sessionId === next.sessionId && row.level === next.level && row.label === next.label
      );
    }) &&
    before.spaceGrants.every((grant, i) => {
      const next = after.spaceGrants[i];
      return (
        grant.spaceId === next.spaceId &&
        grant.tasks === next.tasks &&
        grant.createdAt === next.createdAt
      );
    })
  );
}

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
  changed(machineId?: string): void;
  after(fn: () => void, ms: number): () => void;
  log: {
    info(message: string): void;
    error(message: string, details: { message: string }): void;
  };
  activeGuestLinks(): GuestLinkRecord[];
}) {
  const { store, monitor } = deps;
  const sessions = () => new Map(monitor.sessions().map((s) => [s.sessionId, s]));
  let previousSessions: LocalSessions | null = null;
  let blocked = false;
  // If a membership change reaches us while the link file is unwritable, keep invalidation
  // pending and refuse those return paths until the same generations are committed.
  const pending = new Map<string, Set<string>>();
  const deletedSpaces = new Set<string>();

  let attempt = 0;
  let cancelRetry: (() => void) | undefined;
  function writeFailed(error: unknown): void {
    if (attempt === 0)
      deps.log.error('Guest access could not be reconciled', { message: String(error) });
    if (cancelRetry) return;
    cancelRetry = deps.after(
      () => {
        cancelRetry = undefined;
        if (reconcile()) deps.changed();
      },
      backoffMs(attempt++, () => 0.5),
    );
  }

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
    current: LocalSessions,
    reconciliation?: { deferred: boolean },
  ): boolean {
    const active = new Set<string>();
    for (const [id, session] of current) {
      if (effective(next, session).level !== 'none') active.add(id);
    }
    const saved = new Set(link.guestEffectiveSessionIds);
    const unshared = new Set([...saved].filter((id) => !active.has(id)));
    const added = [...active].filter((id) => !saved.has(id));
    const previousPending = pending.get(link.linkId);
    const invalidate = new Set([...(previousPending ?? []), ...unshared]);
    const changed = !sameRules(link, next);
    if (!reconciliation && !changed) return false;
    const needsWrite =
      changed || invalidate.size > 0 || added.length > 0 || pending.has(link.linkId);
    if (needsWrite) {
      if (!reconciliation && blocked)
        throw new RpcFault('unavailable', 'Saved guest access is waiting to be reconciled');
      if (reconciliation?.deferred) {
        pending.set(link.linkId, invalidate);
        return invalidate.size > (previousPending?.size ?? 0);
      }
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
        if (!reconciliation) throw error;
        pending.set(link.linkId, invalidate);
        writeFailed(error);
        return true;
      }
    }
    for (const id of invalidate) {
      const row = link.shares.find(({ sessionId }) => sessionId === id);
      audit('share.remove', link, id, saved.has(id) && (!row || row.level === 'inherit'));
    }
    for (const id of added) audit('share.add', link, id, effective(next, current.get(id)).viaSpace);
    return needsWrite;
  }

  function updateRow(link: GuestLinkRecord, current: LocalSessions, row: GuestSessionAccessRow) {
    const session = current.get(row.sessionId);
    if (row.level === 'none' && !hasSpaceGrant(link.spaceGrants, session?.spaceId ?? null))
      row = { ...row, level: 'inherit' };
    const old = link.shares.find(({ sessionId }) => sessionId === row.sessionId);
    const keep = row.level !== 'inherit' || row.label !== null;
    const shares =
      old && keep
        ? link.shares.map((item) => (item === old ? row : item))
        : link.shares.filter(({ sessionId }) => sessionId !== row.sessionId);
    if (!old && keep) shares.push(row);
    if (shares.length > GUEST_SESSION_FILE_MAX)
      throw new RpcFault(
        'unavailable',
        `Guest links can store up to ${GUEST_SESSION_FILE_MAX} session access rows`,
      );
    const next = { shares, spaceGrants: link.spaceGrants };
    if (
      isGrant(row) &&
      (!old || !isGrant(old)) &&
      levelRank[effective(next, session).level] > levelRank[effective(link, session).level] &&
      shares.filter(isGrant).length > GUEST_SESSION_ROW_MAX
    )
      throw new RpcFault('unavailable', 'This guest has too many session access rows');
    if (edit(link, next, current)) deps.changed(link.machineId);
  }

  function requireSession(current: LocalSessions, sessionId: string) {
    if (!current.has(sessionId)) throw new RpcFault('not_found', 'No such local session');
  }

  function isPublished(link: GuestLinkRecord, sessionId: string): boolean {
    return (
      !blocked &&
      link.guestEffectiveSessionIds.includes(sessionId) &&
      !pending.get(link.linkId)?.has(sessionId)
    );
  }

  function reconcile(deletedSpaceId?: string) {
    if (deletedSpaceId !== undefined) deletedSpaces.add(deletedSpaceId);
    try {
      if (!store.status('guest').known) return false;
      const allowWrite = cancelRetry === undefined;
      const current = sessions();
      const { ids: spaces, complete } = monitor.spaceIds();
      const links = store.links().filter((link) => link.trust === 'guest');
      const remaining = new Set(links.map(({ linkId }) => linkId));
      for (const linkId of pending.keys()) if (!remaining.has(linkId)) pending.delete(linkId);

      let changed = blocked || previousSessions?.size !== current.size;
      for (const [id, session] of current) {
        const previous = previousSessions?.get(id);
        changed ||=
          !previous || previous.spaceId !== session.spaceId || previous.home !== session.home;
      }
      for (const link of links) {
        const spaceGrants = link.spaceGrants.filter(
          ({ spaceId }) => !deletedSpaces.has(spaceId) && (!complete || spaces.has(spaceId)),
        );
        const shares = link.shares.flatMap((row) => {
          const session = current.get(row.sessionId);
          if (!session) return [];
          if (row.level !== 'none' || hasSpaceGrant(spaceGrants, session.spaceId)) return [row];
          return row.label === null ? [] : [{ ...row, level: 'inherit' as const }];
        });
        changed =
          edit(link, { shares, spaceGrants }, current, { deferred: !allowWrite }) || changed;
      }
      previousSessions = current;
      if (allowWrite) {
        blocked = false;
        if (pending.size === 0) {
          deletedSpaces.clear();
          if (attempt > 0) deps.log.info('Guest access changes saved after retry');
          attempt = 0;
        }
      }
      return changed;
    } catch (error) {
      blocked = true;
      writeFailed(error);
      return true;
    }
  }

  const startGains = (spaceId: string): MoveAccessGain[] | null => {
    if (!store.status('guest').known) return null;
    return deps
      .activeGuestLinks()
      .filter((link) => hasSpaceGrant(link.spaceGrants, spaceId))
      .map(({ linkId, name }) => ({ linkId, name }));
  };

  return {
    views(links: readonly { link: GuestLinkRecord; shareable: boolean }[]) {
      const byLinkId = new Map<string, GuestAccessView>();
      if (links.length === 0) return byLinkId;
      const local = blocked ? [] : [...sessions()];
      const realUserHome = realPathLeaf(homedir());
      const homeAttachmentBlocks = Object.fromEntries(
        local.map(([id, session]) => [
          id,
          guestAttachmentsBlockedAtHome(session.home, realUserHome),
        ]),
      );
      for (const { link, shareable } of links) {
        byLinkId.set(link.linkId, {
          guestAttachmentsBlockedAtHome: homeAttachmentBlocks,
          sessionRows: link.shares,
          spaceLevels: Object.fromEntries(
            link.spaceGrants.map(({ spaceId, tasks }) => [spaceId, tasks ? 'tasks' : 'message']),
          ),
          effectiveLevels: Object.fromEntries(
            local.map(([id, session]) => [
              id,
              shareable && isPublished(link, id) ? effective(link, session).level : 'none',
            ]),
          ),
        });
      }
      return byLinkId;
    },
    startGains,
    projectMoveRefusal(
      sessionId: string | null,
      spaceId: string,
      confirmed: readonly string[],
    ): ProjectMoveRefusal | null {
      const current = sessionId === null ? undefined : sessions().get(sessionId);
      if (sessionId !== null && !current) {
        return {
          reason: 'links-unavailable',
          message: 'Space access is not ready yet. Try again.',
        };
      }
      if (current?.spaceId === spaceId) return null;
      const status = store.status('guest');
      if (!status.known)
        return {
          reason: 'links-unavailable',
          message:
            status.reason === 'corrupt-not-backed-up'
              ? `${LINKS_MOVE_UNAVAILABLE_MESSAGE} ${GUEST_LINK_BACKUP_HINT}`
              : LINKS_MOVE_UNAVAILABLE_MESSAGE,
        };
      const gains = current
        ? deps
            .activeGuestLinks()
            .filter(
              (link) =>
                effective(link, current).level === 'none' &&
                effective(link, { ...current, spaceId }).level !== 'none',
            )
            .map(({ linkId, name }) => ({ linkId, name }))
        : (startGains(spaceId) ?? []);
      const accepted = new Set(confirmed);
      return gains.length > 0 &&
        (accepted.size !== gains.length || gains.some(({ linkId }) => !accepted.has(linkId)))
        ? { reason: 'needs_confirmation', gains, rules: [] }
        : null;
    },
    directory(link: GuestLinkRecord) {
      if (blocked) return [];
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
      if (
        (blocked && link.guestEffectiveSessionIds.includes(sessionId)) ||
        pending.get(link.linkId)?.has(sessionId)
      )
        return undefined;
      return Object.hasOwn(link.guestShareGeneration, sessionId)
        ? link.guestShareGeneration[sessionId]
        : 0;
    },
    reconcile,
    stop() {
      cancelRetry?.();
      cancelRetry = undefined;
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
    setSpaceLevel(
      link: GuestLinkRecord,
      spaceId: string,
      level: GuestAccessLevel,
      confirmed: boolean,
    ) {
      const previous = link.spaceGrants.find((grant) => grant.spaceId === spaceId);
      const previousLevel = previous ? (previous.tasks ? 'tasks' : 'message') : 'none';
      if (level !== 'none' && !monitor.spaceIds().ids.has(spaceId))
        throw new RpcFault('not_found', 'No such space');
      if (levelRank[level] > levelRank[previousLevel] && !confirmed)
        throw new RpcFault('needs_confirmation', 'Confirm the increase in space access first');

      const current = sessions();
      const shares =
        level === 'none'
          ? link.shares.filter(({ sessionId }) => current.get(sessionId)?.spaceId !== spaceId)
          : link.shares;
      const updated = {
        spaceId,
        tasks: level === 'tasks',
        createdAt: previous?.createdAt ?? new Date(deps.now()).toISOString(),
      };
      const spaceGrants =
        level === 'none'
          ? link.spaceGrants.filter((grant) => grant !== previous)
          : previous
            ? link.spaceGrants.map((grant) => (grant === previous ? updated : grant))
            : [...link.spaceGrants, updated];
      if (spaceGrants.length > GUEST_SPACE_GRANT_MAX)
        throw new RpcFault('unavailable', 'This guest has too many space grants');
      if (edit(link, { shares, spaceGrants }, current)) deps.changed(link.machineId);
    },
  };
}
