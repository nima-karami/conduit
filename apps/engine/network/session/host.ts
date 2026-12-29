import type { DatabaseSync } from 'node:sqlite';
import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { NetworkPeer, NetworkPeerOptions } from '@conduit/protocol/network/peer';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { createAccessCheck } from '../access/access-check';
import type { AuditSink } from '../audit-log';
import { ANSWERING_MS } from './accept';
import { createActivity } from './activity';
import { createHeartbeat, heartbeatPages } from './heartbeat';
import { createCapacityReport, createLoadReports } from './load-reports';
import type { MachineMeter } from './machine-meter';
import type { createMachineSettings } from './machine-settings';
import type { Reported } from './placements';
import { createRefusedAudit } from './refused-audit';
import { createSessionRelay } from './relay';
import { createTerminalService } from './terminal';

type PageInput = Parameters<typeof heartbeatPages>;
type Source = Parameters<typeof createAccessCheck>[0];
type Deps = Pick<
  Source,
  'owner' | 'issuer' | 'keys' | 'activeTask' | 'ownersOnly' | 'accepted' | 'departureLimits'
> &
  Pick<
    Parameters<typeof createTerminalService>[0],
    | 'input'
    | 'submit'
    | 'observe'
    | 'running'
    | 'onOutput'
    | 'ended'
    | 'sizeOwner'
    | 'machine'
    | 'desk'
    | 'here'
  > &
  Pick<
    Parameters<typeof createSessionRelay>[0],
    'resolve' | 'open' | 'signedOut' | 'ownPort' | 'dropped' | 'log'
  > & {
    departureCandidates?(): readonly { session: string; people: readonly string[] }[];
    db: DatabaseSync;
    audit?: AuditSink;
    cloud: CloudCaller;
    connect(options: Pick<NetworkPeerOptions, 'revoked' | 'revokedKnown'>): NetworkPeer;
    settings: ReturnType<typeof createMachineSettings>;
    /** Without one the others see no numbers for this machine. */
    meter?: MachineMeter;
    form: 'full' | 'lite';
    version: string;
    agents(): PageInput[0]['agents'];
    /** Questions of other machines' agents that wait here for the owner. */
    remoteAsks(): number;
    sessions(): Omit<PageInput[1][number], 'controller'>[];
    connections(): PageInput[2];
    reported(sessions: Reported): void;
    /** The Cloud didn't take the report, so the others see this machine as offline. */
    reportRefused(reason: NetworkErrorCode | 'read_failed'): void;
  };
export function createSessionHost(d: Deps) {
  const { owner, machine, settings, cloud } = d;
  const enabled = () => settings.read().remoteAccess;
  const access = createAccessCheck({
    owner,
    issuer: d.issuer,
    keys: d.keys,
    engine: machine,
    clock: () => performance.now(),
    remoteEnabled: enabled,
    activeTask: d.activeTask,
    ownersOnly: d.ownersOnly,
    accepted: d.accepted,
    departureLimits: d.departureLimits,
  });
  const activity = createActivity(d.db, machine, owner, (body, signal) =>
    cloud.call('POST engine-activity', { body, signal }),
  );
  const terminal = createTerminalService({
    owner,
    machine,
    sizeOwner: d.sizeOwner,
    input: d.input,
    submit: d.submit,
    observe: d.observe,
    running: d.running,
    onOutput: d.onOutput,
    ended: d.ended,
    desk: d.desk,
    here: d.here,
    canType: (who, session) => access.decide(who, 'type', { kind: 'session', machine, session }).ok,
    activity(session, who, what) {
      activity.record(session, who, what);
      heartbeat.changed();
    },
  });
  function refusals() {
    const bySession = new Map<string, string[]>();
    for (const { session, people } of d.departureCandidates?.() ?? []) {
      const blocked = people.filter(
        (person) =>
          !access.decide({ person, device: '', via: 'client' }, 'view', {
            kind: 'session',
            machine,
            session,
          }).ok,
      );
      if (blocked.length) bySession.set(session, blocked);
    }
    return bySession;
  }
  let lastReportRefusals = '[]';
  const read = () => {
    const state = settings.read();
    const refused = refusals();
    lastReportRefusals = JSON.stringify([...refused]);
    return heartbeatPages(
      {
        ...state,
        form: d.form,
        version: d.version,
        agents: d.agents(),
        asks: (state.remoteAccess && d.remoteAsks()) || undefined,
      },
      state.remoteAccess
        ? // The Cloud shows a session to everyone who may see this machine.
          d
            .sessions()
            .filter((s) => !d.ownersOnly(s.id))
            .map((s) => ({
              ...s,
              controller: terminal.controller(s.id),
              refused: refused.get(s.id),
            }))
        : [],
      state.remoteAccess ? d.connections() : [],
    );
  };
  const capacity = d.meter && createCapacityReport(cloud, d.meter);
  const heartbeat = createHeartbeat(
    cloud,
    access,
    read,
    (pages) => {
      void capacity?.reported();
      const agreed = new Map(
        pages.flatMap((page) =>
          (page.agreed ?? []).flatMap(({ people, sessions }) =>
            sessions.map((session) => [session, people] as const),
          ),
        ),
      );
      d.reported(
        new Map(
          pages.flatMap((page) =>
            page.sessions.map(
              ({ session, space }) =>
                [session, { space, agreed: agreed.get(session) ?? [] }] as const,
            ),
          ),
        ),
      );
    },
    d.reportRefused,
  );
  const stopWatchingAccess = access.onChanged(() => {
    terminal.recheckAccess();
    if (JSON.stringify([...refusals()]) !== lastReportRefusals) heartbeat.changed();
  });
  /** Remote access was just turned off. Every channel refuses at once, but still says why, or that it worked. */
  let leaving: ReturnType<typeof setTimeout> | undefined;
  const peer = d.connect({
    revoked: (id) => (!enabled() && !leaving) || access.revoked(id),
    revokedKnown: access.revokedKnown,
  });
  const relay = createSessionRelay({
    peer,
    access,
    terminal,
    heartbeat,
    settings,
    resolve: d.resolve,
    open: d.open,
    dropped: d.dropped,
    log: d.log,
    refusedAudit:
      d.audit &&
      createRefusedAudit(d.audit, owner, (who, on) => {
        const known =
          on.kind === 'machine'
            ? on.id === machine
            : on.kind === 'session' &&
              on.machine === machine &&
              d.sessions().some(({ id }) => id === on.session);
        return known && access.decide(who, 'view', on).ok;
      }),
    ownPort: d.ownPort,
    signedOut: d.signedOut,
  });
  const load = d.meter && createLoadReports(cloud, enabled, d.meter);
  const stopHearingWhoLooks = peer.onEvent((event) => {
    if (event.t === 'load-wanted') load?.wanted();
  });
  return {
    peer,
    access,
    activity,
    terminal,
    changed: heartbeat.changed,
    confirmAccess: heartbeat.confirmAccess,
    asksChanged: heartbeat.asksChanged,
    settingsChanged() {
      clearTimeout(leaving);
      leaving = undefined;
      if (!enabled()) {
        // Before the channels hear of it: the first that closes would end the connection for all.
        leaving = setTimeout(() => {
          leaving = undefined;
        }, 2 * ANSWERING_MS);
        leaving.unref();
      }
      access.refresh();
      heartbeat.changed();
    },
    async close() {
      clearTimeout(leaving);
      stopWatchingAccess();
      stopHearingWhoLooks();
      load?.close();
      capacity?.close();
      try {
        await relay.close();
      } finally {
        activity.close();
      }
    },
  };
}
