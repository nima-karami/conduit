import { describe, expect, it } from 'vitest';
import {
  createMonitorPublisher,
  type LocalMonitorSession,
  type MonitorSource,
  monitorRows,
  type PublisherLink,
  snapshotFor,
} from '../../server/network/monitor-publisher';
import type { DirectoryEntry } from '../../src/conduit-mcp/tools';
import type { Capabilities, LinkFrame } from '../../src/contracts/link-protocol';
import type { SessionView } from '../../src/contracts/server-protocol';

const session: LocalMonitorSession = {
  spaceId: null,
  sessionId: 's1',
  handle: 'claude-1',
  label: 'Claude',
  agent: 'claude',
  presence: 'idle',
  messaging: 'connected',
  messageable: true,
  notices: 'typed',
  home: '/w',
  roots: [],
  attention: { attentionReason: null, completions: 2 },
  completions: 2,
  limit: null,
  status: 'running',
};
const source: MonitorSource = {
  spaceIds: () => ({ ids: new Set(), complete: true }),
  sessions: () => [session],
  requests: () => [
    {
      requestId: 'r_1',
      type: 'approve',
      summary: 'run tests',
      sessionHandle: 'claude-1',
      createdAt: 'x',
    },
  ],
  youUnread: () => 3,
  ownerPresence: () => 'away',
  agents: () => [{ id: 'claude', label: 'Claude' }],
};
const caps = (messaging: boolean, monitor: boolean, drive: boolean): Capabilities => ({
  messaging,
  monitor,
  drive,
});

describe('snapshotFor', () => {
  it('no snapshot row carries the local space id', () => {
    const placed = { ...source, sessions: () => [{ ...session, spaceId: 'p1' }] };
    const rows = snapshotFor(caps(true, true, true), placed, 1)?.sessions;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('p1');
  });
  it('sends nothing when neither messaging nor monitor is enabled', () => {
    expect(snapshotFor(caps(false, false, true), source, 1)).toBeNull();
  });
  it('messaging only: handled session rows, stripped of home, roots, attention and asks', () => {
    const handleless: LocalMonitorSession = { ...session, sessionId: 's2', handle: null };
    const messagingOnly: MonitorSource = {
      ...source,
      sessions: () => [session, handleless],
    };
    const { spaceId: _spaceId, ...wireSession } = session;
    expect(snapshotFor(caps(true, false, false), messagingOnly, 1)).toEqual({
      seq: 1,
      sessions: [
        {
          ...wireSession,
          home: '',
          roots: [],
          attention: { attentionReason: null, completions: 0 },
          completions: 0,
          limit: null,
          openedBy: null,
        },
      ],
      requests: [],
      youUnread: 0,
      ownerPresence: 'here',
      agents: [],
    });
  });
  it('messaging only: the opener is not shown either', () => {
    const opened: MonitorSource = {
      ...source,
      sessions: () => [{ ...session, openedBy: { handle: 'claude-0', machineId: null } }],
    };
    const snap = snapshotFor(caps(true, false, false), opened, 1);
    expect(snap?.sessions.map((s) => s.openedBy)).toEqual([null]);
  });
  it('monitor adds asks, unread and presence; drive adds the agent list', () => {
    const s = snapshotFor(caps(true, true, true), source, 4);
    expect(s?.requests).toHaveLength(1);
    expect(s?.youUnread).toBe(3);
    expect(s?.ownerPresence).toBe('away');
    expect(s?.agents).toEqual([{ id: 'claude', label: 'Claude' }]);
  });
});

describe('monitor publisher', () => {
  function setup(
    links: PublisherLink[],
    monitor = source,
    sendResult = (): boolean | null => true,
  ) {
    const sent: Array<{ machineId: string; frame: LinkFrame }> = [];
    let fire: (() => void) | null = null;
    const pub = createMonitorPublisher({
      source: monitor,
      guestSessions: () => [],
      links: () => links,
      send: (machineId, frame) => {
        sent.push({ machineId, frame });
        return sendResult();
      },
      after: (fn) => {
        fire = fn;
        return () => {
          fire = null;
        };
      },
    });
    return { pub, sent, fire: () => fire?.() };
  }

  it('omits request priority below minor 13 and forwards it from minor 13', () => {
    const { pub, sent } = setup(
      [12, 13].map((peerMinor) => ({
        trust: 'own',
        machineId: `m-${peerMinor}`,
        state: 'up',
        capabilities: caps(true, true, false),
        peerMinor,
      })),
      { ...source, requests: () => source.requests().map((r) => ({ ...r, priority: 'urgent' })) },
    );
    pub.pushTo('m-12');
    pub.pushTo('m-13');
    expect(sent[0].frame).toMatchObject({ snapshot: { requests: source.requests() } });
    const legacy = sent[0].frame;
    expect(legacy.t === 'snapshot' && legacy.snapshot.requests[0]).not.toHaveProperty('priority');
    expect(sent[1].frame).toMatchObject({ snapshot: { requests: [{ priority: 'urgent' }] } });
  });

  it('coalesces changes into one push per live link, with rising seq', () => {
    const { pub, sent, fire } = setup([
      {
        trust: 'own' as const,
        machineId: 'm-1',
        state: 'up',
        capabilities: caps(true, true, false),
      },
      {
        trust: 'own' as const,
        machineId: 'm-2',
        state: 'down',
        capabilities: caps(true, true, false),
      },
      {
        trust: 'own' as const,
        machineId: 'm-3',
        state: 'degraded',
        capabilities: caps(false, false, false),
      },
    ]);
    pub.changed();
    pub.changed();
    fire();
    expect(sent.map((s) => s.machineId)).toEqual(['m-1']);
    pub.pushTo('m-1');
    const seqs = sent.map((s) => (s.frame.t === 'snapshot' ? s.frame.snapshot.seq : -1));
    expect(seqs[1]).toBeGreaterThan(seqs[0] ?? 0);
  });

  it('publishes changed monitor facts once and can resend them when the connection changes', () => {
    let youUnread = 3;
    const { pub, sent, fire } = setup(
      [{ trust: 'own', machineId: 'peer', state: 'up', capabilities: caps(true, true, false) }],
      { ...source, youUnread: () => youUnread },
    );
    pub.pushTo('peer');
    pub.changed();
    fire();
    expect(sent).toHaveLength(1);

    youUnread = 4;
    pub.changed();
    fire();
    pub.changed();
    fire();
    expect(sent).toHaveLength(2);
    expect(sent[1].frame).toMatchObject({ snapshot: { youUnread: 4 } });

    pub.pushTo('peer');
    expect(sent).toHaveLength(3);
    expect(sent[2].frame).toMatchObject({ snapshot: { youUnread: 4 } });
  });

  it('resends unchanged facts through ordinary invalidation after a link goes down', () => {
    const link: PublisherLink = {
      trust: 'own',
      machineId: 'peer',
      state: 'up',
      capabilities: caps(true, true, false),
    };
    const { pub, sent, fire } = setup([link]);
    pub.changed();
    fire();
    link.state = 'down';
    pub.changed();
    fire();
    expect(sent).toHaveLength(1);

    link.state = 'up';
    pub.changed();
    fire();
    expect(sent).toHaveLength(2);
  });

  it('does not treat a send with no connection as a published snapshot', () => {
    let connected = false;
    const { pub, sent, fire } = setup(
      [{ trust: 'own', machineId: 'peer', state: 'up', capabilities: caps(true, true, false) }],
      source,
      () => (connected ? true : null),
    );
    pub.changed();
    fire();
    expect(sent).toHaveLength(1);
    connected = true;
    pub.changed();
    fire();
    pub.changed();
    fire();
    expect(sent).toHaveLength(2);
  });

  it('resends equal facts when a capability change forces a refresh', () => {
    const link: PublisherLink = {
      trust: 'own',
      machineId: 'peer',
      state: 'up',
      capabilities: caps(true, true, false),
    };
    const { pub, sent, fire } = setup([link], { ...source, agents: () => [] });
    pub.pushTo('peer');
    link.capabilities = caps(true, true, true);
    pub.pushTo('peer');
    pub.changed();
    fire();

    expect(sent.map(({ frame }) => frame)).toEqual([
      expect.objectContaining({ snapshot: expect.objectContaining({ seq: 1, agents: [] }) }),
      expect.objectContaining({ snapshot: expect.objectContaining({ seq: 2, agents: [] }) }),
    ]);
  });

  it('shows an opener only to a peer at protocol minor 2 or above', () => {
    const opened: MonitorSource = {
      ...source,
      sessions: () => [{ ...session, openedBy: { handle: 'claude-0', machineId: null } }],
    };
    const sent: Array<{ machineId: string; frame: LinkFrame }> = [];
    const pub = createMonitorPublisher({
      source: opened,
      guestSessions: () => [],
      links: () => [
        {
          trust: 'own' as const,
          machineId: 'm-1',
          state: 'up',
          capabilities: caps(true, true, false),
          peerMinor: 1,
        },
        {
          trust: 'own' as const,
          machineId: 'm-2',
          state: 'up',
          capabilities: caps(true, true, false),
          peerMinor: 2,
        },
        {
          trust: 'own' as const,
          machineId: 'm-3',
          state: 'up',
          capabilities: caps(true, true, false),
        },
      ],
      send: (machineId, frame) => {
        sent.push({ machineId, frame });
        return true;
      },
      after: (fn) => {
        fn();
        return () => {};
      },
    });
    pub.changed();
    const row = (machineId: string) => {
      const frame = sent.find((x) => x.machineId === machineId)?.frame;
      if (frame?.t !== 'snapshot') throw new Error('no snapshot');
      const [first] = frame.snapshot.sessions;
      return first;
    };
    expect(row('m-1')).not.toHaveProperty('openedBy');
    expect(row('m-3')).not.toHaveProperty('openedBy');
    expect(row('m-2')?.openedBy).toEqual({ handle: 'claude-0', machineId: null });
  });

  it('stop cancels a pending push', () => {
    const { pub, sent, fire } = setup([
      {
        trust: 'own' as const,
        machineId: 'm-1',
        state: 'up',
        capabilities: caps(true, false, false),
      },
    ]);
    pub.changed();
    pub.stop();
    fire();
    expect(sent).toEqual([]);
  });
});

function dirEntry(
  over: Partial<DirectoryEntry> & Pick<DirectoryEntry, 'handle' | 'sessionId'>,
): DirectoryEntry {
  return {
    openedBy: null,
    label: 'L',
    agent: 'claude',
    project: null,
    home: '/w',
    roots: [],
    presence: 'idle',
    messaging: 'connected',
    connectable: true,
    notices: 'typed',
    ...over,
  };
}

const viewOf = (id: string): SessionView => ({
  id,
  name: id,
  agentId: 'claude',
  home: '/w',
  roots: [],
  status: 'running',
  attentionReason: null,
  completions: 0,
  createdAt: 0,
  lastActiveAt: 0,
  runtime: { generation: null, spawn: 'none', reportedStatus: null, lastSize: null },
});

describe('monitorRows: openedBy', () => {
  it('names a local opener by its handle, machineId null', () => {
    const rows = monitorRows(
      [viewOf('s-lead'), viewOf('s-helper')],
      [
        dirEntry({ handle: 'claude-1', sessionId: 's-lead' }),
        dirEntry({ handle: 'claude-2', sessionId: 's-helper', openedBy: 's-lead' }),
      ],
    );
    expect(rows.map((r) => [r.sessionId, r.openedBy])).toEqual([
      ['s-lead', null],
      ['s-helper', { handle: 'claude-1', machineId: null }],
    ]);
  });

  it('names no opener when the opener has no listed handle', () => {
    const rows = monitorRows(
      [viewOf('s-helper')],
      [dirEntry({ handle: 'claude-2', sessionId: 's-helper', openedBy: 'gone' })],
    );
    expect(rows[0]?.openedBy).toBeNull();
  });
});

it('includes non-MCP sessions in the monitor snapshot without granting messaging', () => {
  const rows = monitorRows(
    [
      {
        id: 'echo',
        name: 'Echo',
        agentId: 'echo',
        home: '/w',
        roots: [],
        status: 'running',
        attentionReason: null,
        completions: 0,
        createdAt: 0,
        lastActiveAt: 0,
        runtime: { generation: null, spawn: 'none', reportedStatus: null, lastSize: null },
      },
    ],
    [],
  );
  expect(rows).toMatchObject([
    {
      sessionId: 'echo',
      handle: null,
      label: 'Echo',
      agent: 'echo',
      messaging: 'unavailable',
      messageable: false,
      notices: 'pull',
    },
  ]);
});

it('publishes the configured agent ID so a session can resolve its catalog label', () => {
  const rows = monitorRows(
    [{ ...viewOf('s-studio'), agentId: 'studio-assistant' }],
    [dirEntry({ handle: 'claude-1', sessionId: 's-studio', agent: 'claude' })],
  );
  expect(rows[0]?.agent).toBe('studio-assistant');
});

const detail = {
  createdAt: 123,
  lastActiveAt: 456,
  statusText: { text: 'Working' },
  icon: { kind: null, override: 'rocket' },
  space: null,
};

it('a peer below minor 13 gets none of the detail fields', () => {
  const sent: LinkFrame[] = [];
  const pub = createMonitorPublisher({
    source: { ...source, sessions: () => [{ ...session, ...detail }] },
    guestSessions: () => [],
    links: () =>
      [12, 13].map((peerMinor) => ({
        machineId: String(peerMinor),
        peerMinor,
        state: 'up',
        trust: 'own',
        capabilities: caps(true, true, false),
      })),
    send: (_id, frame) => {
      sent.push(frame);
      return true;
    },
    after: () => () => {},
  });
  pub.pushTo('12');
  pub.pushTo('13');
  const [oldPeer, currentPeer] = sent;
  expect(oldPeer?.t).toBe('snapshot');
  expect(currentPeer?.t).toBe('snapshot');
  if (oldPeer?.t !== 'snapshot' || currentPeer?.t !== 'snapshot') return;
  for (const key of Object.keys(detail)) {
    expect(oldPeer.snapshot.sessions[0]).not.toHaveProperty(key);
  }
  expect(currentPeer.snapshot.sessions[0]).toMatchObject(detail);
});

it('a messaging-only peer gets no detail', () => {
  const detailed = { ...source, sessions: () => [{ ...session, ...detail }] };
  const row = snapshotFor(caps(true, false, false), detailed, 1)?.sessions[0];
  expect(row?.handle).toBe(session.handle);
  for (const key of Object.keys(detail)) expect(row).not.toHaveProperty(key);
});

it('the status text is the one for the state', () => {
  const view = viewOf('s1');
  const blockedStatusText = { text: 'Blocked' };
  const finishedMessage = { text: 'Finished' };
  const runtime = {
    ...view.runtime,
    statusText: detail.statusText,
    blockedStatusText,
    finishedMessage,
  };
  const rows = monitorRows(
    [
      { ...view, runtime, attentionReason: 'blocked' },
      { ...view, runtime, completions: 1 },
      { ...view, runtime, completions: 1, busy: true },
    ],
    [],
  );
  expect(rows.map((row) => row.statusText)).toEqual([
    blockedStatusText,
    finishedMessage,
    detail.statusText,
  ]);
});

it('space is null', () => {
  const [row] = monitorRows(
    [
      {
        ...viewOf('s1'),
        projectId: 'private',
        createdAt: 123,
        lastActiveAt: 456,
        iconOverride: 'rocket',
      },
    ],
    [],
  );
  expect(row).toMatchObject({
    space: null,
    createdAt: detail.createdAt,
    lastActiveAt: detail.lastActiveAt,
    icon: detail.icon,
  });
});

it('exposes a shared space only to supported peers and keeps the local ID off the wire', () => {
  const peer = (minor: number): PublisherLink => ({
    machineId: String(minor),
    state: 'up',
    trust: 'own',
    peerMinor: minor,
    capabilities: caps(true, true, false),
  });
  let name = 'Work';
  const view = { ...viewOf('s1'), projectId: 'local-secret' };
  const sent: LinkFrame[] = [];
  let flush: (() => void) | undefined;
  const pub = createMonitorPublisher({
    source: {
      ...source,
      sessions: () => monitorRows([view], [], () => ({ sharedId: 'shared', name })),
    },
    links: () => [peer(13), peer(14)],
    guestSessions: () => [],
    send: (_peer, frame) => {
      sent.push(frame);
      return true;
    },
    after: (fn) => {
      flush = fn;
      return () => {};
    },
  });
  pub.pushTo('13');
  pub.pushTo('14');
  expect(sent[0]).toMatchObject({ snapshot: { sessions: [{ space: null }] } });
  expect(sent[1]).toMatchObject({
    snapshot: { sessions: [{ space: { sharedId: 'shared', name: 'Work' } }] },
  });
  expect(JSON.stringify(sent)).not.toContain('local-secret');
  name = 'Renamed';
  pub.changed();
  flush?.();
  expect(sent.at(-1)).toMatchObject({
    snapshot: { sessions: [{ space: { sharedId: 'shared', name: 'Renamed' } }] },
  });
});
