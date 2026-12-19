import { capStatusText, STATUS_TEXT_LIMIT } from '../../src/agent-status-text';
import type { DirectoryEntry } from '../../src/conduit-mcp/tools';
import {
  type Capabilities,
  type LinkFrame,
  type LinkState,
  type MonitorSession,
  type MonitorSnapshot,
  SESSION_DETAIL_MIN_MINOR,
  SPACE_SYNC_MIN_MINOR,
} from '../../src/contracts/link-protocol';
import type { GuestSessionDirectoryRow } from '../../src/contracts/network-state';
import type { LinkTrust } from '../../src/contracts/remote-principal';
import type { SessionView } from '../../src/contracts/server-protocol';
import { linkPolicy } from '../../src/network/link-policy';

// Pushes this server's sessions, attention and asks to each linked peer (plan T5.3). What a peer
// gets follows what *I* enable on its link (NET §4.1): session rows for messaging or monitor,
// asks/unread/presence for monitor, the agent list for drive. Nothing for neither.

export type LocalMonitorSession = MonitorSession & { spaceId: string | null };

export interface MonitorSource {
  sessions(): LocalMonitorSession[];
  spaceIds(): { ids: ReadonlySet<string>; complete: boolean };
  requests(): MonitorSnapshot['requests'];
  youUnread(): number;
  ownerPresence(): 'here' | 'away';
  agents(): MonitorSnapshot['agents'];
}

/** A local opener is named by its handle; a session whose opener has no listed handle names none. */
function openerOf(
  entry: DirectoryEntry | undefined,
  bySession: ReadonlyMap<string, DirectoryEntry>,
): MonitorSession['openedBy'] {
  if (entry?.remoteOpener) return { ...entry.remoteOpener };
  if (!entry?.openedBy) return null;
  const opener = bySession.get(entry.openedBy);
  return opener ? { handle: opener.handle, machineId: null } : null;
}

export function monitorRows(
  sessions: SessionView[],
  directory: DirectoryEntry[],
  sharedOf: (localId: string) => MonitorSession['space'] = () => null,
): LocalMonitorSession[] {
  const bySession = new Map(directory.map((entry) => [entry.sessionId, entry]));
  return sessions.map((session) => {
    const entry = bySession.get(session.id);
    const { blockedStatusText, finishedMessage, statusText } = session.runtime;
    const text =
      session.attentionReason === 'blocked'
        ? blockedStatusText
        : !session.attentionReason && !session.busy && (session.completions ?? 0) > 0
          ? finishedMessage
          : statusText;
    const override = session.iconOverride ?? '';
    return {
      sessionId: session.id,
      spaceId: session.projectId ?? null,
      handle: entry?.handle ?? null,
      label: session.name,
      agent: session.agentId,
      presence:
        entry?.presence ??
        (session.status === 'running' ? (session.busy ? 'busy' : 'idle') : 'exited'),
      messaging: entry?.messaging ?? 'unavailable',
      messageable: entry ? entry.connectable || entry.messaging === 'connected' : false,
      notices: entry?.notices ?? 'pull',
      home: session.home,
      roots: session.roots,
      attention: {
        attentionReason: session.attentionReason ?? null,
        completions: session.completions ?? 0,
        ...(session.stuckReason === undefined ? {} : { stuckReason: session.stuckReason }),
      },
      completions: session.completions ?? 0,
      limit: null,
      status: session.status,
      openedBy: openerOf(entry, bySession),
      ...(Number.isFinite(session.createdAt) && session.createdAt >= 0
        ? { createdAt: session.createdAt }
        : {}),
      ...(Number.isFinite(session.lastActiveAt) && session.lastActiveAt >= 0
        ? { lastActiveAt: session.lastActiveAt }
        : {}),
      ...(text && { statusText: { ...text, text: capStatusText(text.text, STATUS_TEXT_LIMIT) } }),
      icon: {
        kind: session.appIcon ?? null,
        override:
          override.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(override) ? override : null,
      },
      space: session.projectId ? (sharedOf(session.projectId) ?? null) : null,
    };
  });
}

export interface PublisherLink {
  machineId: string;
  state: LinkState;
  capabilities: Capabilities;
  trust: LinkTrust;
  /** The peer's protocol minor from its hello; absent until the hello lands. */
  peerMinor?: number;
}

// see docs/plans/2026-11-16-remote-ssh-routed-tools.plan.md, decision 3: an opener is minor 2
// only, so a peer below it never sees the field its strict parser would refuse.
const OPENER_MIN_MINOR = 2;
const withoutOpeners = (s: MonitorSession): MonitorSession => {
  const shown = { ...s };
  delete shown.openedBy;
  return shown;
};

const withoutDetail = ({
  createdAt: _createdAt,
  lastActiveAt: _lastActiveAt,
  statusText: _statusText,
  icon: _icon,
  space: _space,
  ...row
}: MonitorSession): MonitorSession => row;

export interface MonitorPublisherDeps {
  source: MonitorSource;
  guestSessions(machineId: string): GuestSessionDirectoryRow[];
  links(): PublisherLink[];
  send(machineId: string, frame: LinkFrame): boolean | null;
  /** Runs fn after ms; returns its cancel. */
  after(fn: () => void, ms: number): () => void;
  coalesceMs?: number;
}

export interface MonitorPublisher {
  /** Something local changed: push to every up link, coalesced. */
  changed(): void;
  /** A link just came up or its capabilities changed: push to it now. */
  pushTo(machineId: string): void;
  stop(): void;
}

const COALESCE_MS = 500;
const live = (s: LinkState) => s === 'up' || s === 'degraded';

export function snapshotFor(
  caps: Capabilities,
  source: MonitorSource,
  seq: number,
): MonitorSnapshot | null {
  if (!caps.messaging && !caps.monitor) return null;
  const sessions = source.sessions().map(({ spaceId: _spaceId, ...session }) => session);
  if (!caps.monitor) {
    // A messaging-only peer gets the addressing it needs and nothing about the rest of my work.
    return {
      seq,
      sessions: sessions
        .filter((s) => s.handle !== null)
        .map((s) => ({
          ...withoutDetail(s),
          home: '',
          roots: [],
          attention: { attentionReason: null, completions: 0 },
          completions: 0,
          limit: null,
          // Lineage is part of the rest of my work, which this peer is not shown.
          openedBy: null,
        })),
      requests: [],
      youUnread: 0,
      ownerPresence: 'here',
      agents: caps.drive ? source.agents() : [],
    };
  }
  return {
    seq,
    sessions,
    requests: source.requests(),
    youUnread: source.youUnread(),
    ownerPresence: source.ownerPresence(),
    agents: caps.drive ? source.agents() : [],
  };
}

export function createMonitorPublisher(deps: MonitorPublisherDeps): MonitorPublisher {
  let seq = 0;
  let cancel: (() => void) | null = null;
  const published = new Map<string, string>();

  const push = (link: PublisherLink): void => {
    if (!live(link.state)) return;
    if (!linkPolicy(link).monitor) {
      if (link.capabilities.messaging)
        deps.send(link.machineId, {
          t: 'guest.directory',
          sessions: deps.guestSessions(link.machineId),
        });
      return;
    }
    const snapshot = snapshotFor(link.capabilities, deps.source, 0);
    if (!snapshot) return;
    const minor = link.peerMinor ?? 0;
    if (minor < SESSION_DETAIL_MIN_MINOR) {
      snapshot.sessions = snapshot.sessions.map(withoutDetail);
      snapshot.requests = snapshot.requests.map(({ priority: _priority, ...request }) => request);
    }
    if (
      minor >= SESSION_DETAIL_MIN_MINOR &&
      minor < SPACE_SYNC_MIN_MINOR &&
      link.capabilities.monitor
    )
      snapshot.sessions = snapshot.sessions.map((session) => ({ ...session, space: null }));
    if (minor < OPENER_MIN_MINOR) snapshot.sessions = snapshot.sessions.map(withoutOpeners);
    // A peer's snapshot can invalidate our MCP UI state without changing our monitor facts.
    // Publishing that invalidation back would keep both peers broadcasting.
    const payload = JSON.stringify(snapshot);
    if (published.get(link.machineId) === payload) return;
    snapshot.seq = ++seq;
    const sent = deps.send(link.machineId, {
      t: 'snapshot',
      snapshot,
    });
    if (sent !== null) published.set(link.machineId, payload);
  };

  return {
    changed() {
      if (cancel) return;
      cancel = deps.after(() => {
        cancel = null;
        const links = deps.links();
        const liveIds = new Set(
          links.filter((link) => live(link.state)).map((link) => link.machineId),
        );
        for (const machineId of published.keys()) {
          if (!liveIds.has(machineId)) published.delete(machineId);
        }
        for (const link of links) push(link);
      }, deps.coalesceMs ?? COALESCE_MS);
    },
    pushTo(machineId) {
      published.delete(machineId);
      const link = deps.links().find((l) => l.machineId === machineId);
      if (link) push(link);
    },
    stop() {
      cancel?.();
      cancel = null;
      published.clear();
    },
  };
}
