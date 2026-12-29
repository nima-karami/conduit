// @vitest-environment jsdom
/**
 * Every surface that shows or sounds "needs you" answers a snooze and a mute alike, for an agent here
 * and for one on another machine.
 */
import type { Directory } from '@conduit/protocol/network/directory';
import { describe, expect, it, vi } from 'vitest';
import { createNeedsCounts } from '../../apps/desktop/main/shell/needs-counts';
import { projectBellNeeds } from '../../packages/client/attention/needs-you';
import { withRemoteNeeds } from '../../packages/client/attention/remote-needs';
import { buildStatusBarModel } from '../../packages/client/shell/status-bar-model';
import { needYouEntries, requestsShown, silencesRunEnd } from '../../packages/workspace/attention';
import type { RequestView } from '../../packages/workspace/conduit-mcp/request-types';
import type { QuietState } from '../../packages/workspace/conduit-mcp/ui-types';
import { qualify } from '../../packages/workspace/contracts/machine-id';
import { createAgentAlerts, myAgents } from '../../packages/workspace/network/agent-alerts';
import { trayCounts } from '../../packages/workspace/tray/tray-counts';
import type { AttentionReason, Session } from '../../packages/workspace/types';

// A new reason has to be listed here, and then every surface has to agree on it.
const REASONS: Record<NonNullable<AttentionReason>, boolean> = {
  blocked: true,
  stuck: true,
  bell: false,
};
const NOW = Date.now();
const QUIETS = { none: undefined, snoozed: NOW + 600_000, muted: 'muted' } as const;
const cases = (Object.keys(REASONS) as (keyof typeof REASONS)[]).flatMap((reason) =>
  (Object.keys(QUIETS) as (keyof typeof QUIETS)[]).map((how) => ({ reason, how })),
);
const quietOf = (key: string, how: keyof typeof QUIETS): QuietState => {
  const until = QUIETS[how];
  return { sessions: until === undefined ? {} : { [key]: until }, threads: {} };
};
const agent = (id: string, attentionReason: AttentionReason) =>
  ({ id, name: id, status: 'running', attentionReason }) as Session;

function dock(feed: (counts: ReturnType<typeof createNeedsCounts>) => void) {
  let last = -1;
  let run = () => {};
  const counts = createNeedsCounts({
    publish: (c) => {
      last = c.needsYou;
    },
    setTimer: (fn) => {
      run = fn;
      return 1;
    },
    clearTimer: () => {},
  });
  counts.health('ready');
  feed(counts);
  run();
  return last;
}
const bellOf = (entries: ReturnType<typeof needYouEntries>, open: RequestView[] = []) =>
  projectBellNeeds({
    needs: { requests: { open, ended: [] } },
    agentAttention: entries.filter((e) => e.kind !== 'request' && !e.news),
  } as unknown as Parameters<typeof projectBellNeeds>[0]).count;
const statusBar = (sessions: Session[], entries: ReturnType<typeof needYouEntries>) =>
  buildStatusBarModel({ sessions, activeId: undefined, machine: null, entries }).attentionCount;

describe('an agent here', () => {
  it.each(cases)('that is $reason, $how', ({ reason, how }) => {
    const quiet = quietOf('a', how);
    const needs = REASONS[reason] && how !== 'snoozed';
    const count = needs ? 1 : 0;
    const sessions = [agent('a', reason)];
    const entries = needYouEntries(sessions, [], new Map(), NOW, [], [], quiet);
    expect(bellOf(entries)).toBe(count);
    expect(statusBar(sessions, entries)).toBe(count);
    expect(
      trayCounts(sessions, 'ready', null, { openRequests: [], waitingAsks: 0, quiet }).needsYou,
    ).toBe(count);
    expect(
      dock((c) => {
        c.sessions(sessions);
        c.needs({ requests: { open: [] }, waitingAsks: 0, quiet });
      }),
    ).toBe(count);
    // A finished run or a ring sounds only when nothing quiets it; a need sounds unless snoozed.
    expect(silencesRunEnd('a', reason, quiet, NOW)).toBe(
      how === 'snoozed' || (how === 'muted' && !REASONS[reason]),
    );
  });

  // How a blocked agent nobody looks at really arrives: with a request Conduit raised for it.
  it('that is blocked and snoozed, with its attend request', () => {
    const quiet = quietOf('a', 'snoozed');
    const sessions = [agent('a', 'blocked')];
    const request = { id: 'r', session: 'a', kind: 'attend', source: 'observed' } as RequestView;
    const entries = needYouEntries(
      sessions,
      [],
      new Map(),
      NOW,
      [],
      [{ id: 'r', session: 'a', observedAttend: true }],
      quiet,
    );
    const open = requestsShown([request], quiet, NOW);
    expect(bellOf(entries, open)).toBe(0);
    expect(statusBar(sessions, entries)).toBe(0);
    expect(
      dock((c) => {
        c.sessions(sessions);
        c.needs({ requests: { open: [request] }, waitingAsks: 0, quiet });
      }),
    ).toBe(0);
  });
});

describe('an agent on another machine', () => {
  const machine = '00000000-0000-4000-8000-00000000000b';
  const key = qualify(machine, 'one');
  const directory = (state: 'needs_you' | 'working' | 'idle', asks: number | null = 0) =>
    ({
      me: 'me',
      machines: [{ id: machine, access: 'owner', online: true, remoteAccess: true, owner: 'me' }],
      sessions: [
        {
          machine,
          session: 'one',
          title: 'one',
          state,
          access: 'owner',
          online: true,
          turns: 0,
          ...(asks === null ? {} : { asks }),
        },
      ],
      people: [],
    }) as unknown as Directory;

  it.each(cases)('that is $reason, $how', ({ reason, how }) => {
    const quiet = quietOf(key, how);
    const state = REASONS[reason] ? 'needs_you' : 'idle';
    const count = REASONS[reason] && how !== 'snoozed' ? 1 : 0;
    const agents = myAgents(directory(state), null);
    const sessions = [agent(key, reason)];
    const own = needYouEntries(sessions, [], new Map(), NOW, [], [], quiet);
    expect(bellOf(withRemoteNeeds(own, agents, new Map(), quiet))).toBe(count);
    expect(statusBar(sessions, own)).toBe(count);
    const elsewhere = agents
      .filter((a) => a.needsYou)
      .map(({ machine, session, questions, quietable }) => ({
        machine,
        session,
        questions,
        quietable,
      }));
    expect(
      dock((c) => {
        c.sessions([]);
        c.needs({ requests: { open: [] }, waitingAsks: 0 });
        c.quietThere(quiet.sessions);
        c.remoteAgents(elsewhere, 0);
      }),
    ).toBe(count);

    const alerts = createAgentAlerts();
    alerts.next(directory('working'), null, quiet);
    expect(alerts.next(directory(state), null, quiet).alerts).toHaveLength(count);
  });

  // A request of its own, or an engine or Cloud that doesn't say: snooze must not hide it.
  it.each([
    ['asks for something', 1],
    ['does not say why it waits', null],
  ] as const)('that is snoozed and %s', (_, asks) => {
    const quiet = quietOf(key, 'snoozed');
    const agents = myAgents(directory('needs_you', asks), null);
    expect(bellOf(withRemoteNeeds([], agents, new Map(), quiet))).toBe(1);
    expect(
      dock((c) => {
        c.sessions([]);
        c.needs({ requests: { open: [] }, waitingAsks: 0 });
        c.quietThere(quiet.sessions);
        c.remoteAgents(agents, 0);
      }),
    ).toBe(1);
    const alerts = createAgentAlerts();
    alerts.next(directory('working'), null, quiet);
    expect(alerts.next(directory('needs_you', asks), null, quiet).alerts).toHaveLength(1);
  });

  it('calls once, when the snooze ends, about a need that started during it', () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const quiet = quietOf(key, 'snoozed');
      const alerts = createAgentAlerts();
      const next = (state: 'needs_you' | 'working', q?: QuietState) =>
        alerts.next(directory(state), null, q);
      next('working', quiet);
      expect(next('needs_you', quiet)).toMatchObject({ alerts: [], wakeAt: NOW + 600_000 });
      expect(next('needs_you', quiet).alerts).toEqual([]);
      vi.setSystemTime(NOW + 600_000);
      // The window that told of the snooze may be closed by now: the time was kept.
      expect(next('needs_you').alerts).toHaveLength(1);
      expect(next('needs_you').alerts).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['muted since', 'muted'],
    ['gone', 'gone'],
    ['alerted before the snooze', 'alerted'],
  ] as const)('does not call at the end about a need that is %s', (_, what) => {
    vi.useFakeTimers({ now: NOW });
    try {
      const snoozed = quietOf(key, 'snoozed');
      const alerts = createAgentAlerts();
      const next = (state: 'needs_you' | 'working', q?: QuietState) =>
        alerts.next(directory(state), null, q).alerts.length;
      next('working');
      if (what === 'alerted') expect(next('needs_you')).toBe(1);
      expect(next('needs_you', snoozed)).toBe(0);
      if (what === 'gone') next('working', snoozed);
      vi.setSystemTime(NOW + 600_000);
      expect(
        next(
          what === 'gone' ? 'working' : 'needs_you',
          what === 'muted' ? quietOf(key, 'muted') : snoozed,
        ),
      ).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['snoozed', 'muted'] as const)('keeps a finished run of a %s one quiet', (how) => {
    const alerts = createAgentAlerts();
    const finished = directory('idle');
    for (const row of finished.sessions) row.turns = 1;
    alerts.next(directory('working'), null, quietOf(key, how));
    expect(alerts.next(finished, null, quietOf(key, how)).alerts).toEqual([]);
  });
});
