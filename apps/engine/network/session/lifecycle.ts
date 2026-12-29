import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import { connectNetworkPeer } from '@conduit/protocol/network/connect-peer';
import type { Directory, NetworkEvent } from '@conduit/protocol/network/directory';
import { id } from '@conduit/protocol/network/result';
import type { ControlCommand } from '@conduit/workspace/contracts/terminal-control';
import type { NetworkView } from '../../compose/module';
import { RpcFault } from '../../transport/pipe';
import { createLinksReplaced } from '../../workbench/config/links-replaced';
import { openAuditLog } from '../audit-log';
import { notifyListeners } from '../faults';
import type { createNetworkIdentity } from '../identity/module';
import {
  damagedDatabase,
  openPrivateDatabase,
  repairPrivateStorage,
  storageCheckTimedOut,
  UnsafePrivateStorage,
  windowsCheckReady,
} from '../private-storage';
import { type AgentPort, createAgentNetwork } from '../tasks/agent-network';
import { forgetUnsent } from '../tasks/calls';
import type { AgentView } from '../tasks/network-port';
import { createTaskStore } from '../tasks/task-store';
import type { NetworkLog } from './accept';
import { createAgreements, type SpacePerson } from './agreements';
import { createWorkerPresence } from './attention';
import {
  createDepartures,
  type DepartureChoice,
  type DepartureRequest,
  type StartedSession,
} from './departures';
import { createDesk } from './desk';
import { createSessionHost } from './host';
import type { Caller } from './launch';
import { createNetworkView } from './network-view';
import { createPlacements } from './placements';
import { type CloudMark, createSpaces, type LocalProject } from './spaces';

type Host = ReturnType<typeof createSessionHost>;
type Options = Parameters<typeof createSessionHost>[0];
type Identity = ReturnType<typeof createNetworkIdentity>;
type Connection = NonNullable<ReturnType<Identity['connection']>>;
type Deps = Pick<
  Options,
  | 'version'
  | 'form'
  | 'settings'
  | 'meter'
  | 'sizeOwner'
  | 'observe'
  | 'running'
  | 'onOutput'
  | 'ended'
  | 'input'
  | 'submit'
  | 'here'
  | 'agents'
  | 'remoteAsks'
  | 'ownersOnly'
  | 'dropped'
> & {
  /** Each with its project here; its space is known only once signed in. */
  sessions(): (Omit<ReturnType<Options['sessions']>[number], 'space'> & {
    project: string | null;
  })[];
  /** A project that is missing was deleted only if the list is `complete`. */
  projects(): { list: readonly LocalProject[]; complete: boolean };
  createProject(name: string, theirs: boolean): string | null;
  claimProject(project: string, cloud: CloudMark): void;
  renameProject(project: string, name: string): void;
  removeProject(project: string): void;
  /** The owner moved it somewhere else, so nobody is asked. */
  moveSession(session: string, project: string | null): void;
  /** Another space is known for a project, or none any more. */
  spacesChanged(): void;
  startedSessions(): readonly StartedSession[];
  departures(
    groups: readonly DepartureRequest[],
    decide: (id: string, choice: DepartureChoice) => boolean,
  ): void;
  stopDeparted(session: string): Promise<void>;
  /** The work that agents on other machines ask for. */
  agentWork: AgentPort;
  /** An agent was given a task, or finished one. */
  tasksChanged(): void;
  identity: Identity;
  dir: string;
  warn(): void;
  /** Told once until a save works again. */
  peopleUnsaved(): void;
  /** The sessions stay closed to other machines, until the next try if there is one. */
  notOpened(error: unknown): void;
  /** Letters of an earlier membership may still be readable here. */
  notCleared(): void;
  reportRefused: Parameters<typeof createSessionHost>[0]['reportRefused'];
  /** What other machines ask of this one, for its log. */
  log: NetworkLog;
};
const STORE = 'activity.sqlite';
const PURPOSE = 'network sessions';
const files = [STORE, `${STORE}-journal`, `${STORE}-wal`, `${STORE}-shm`];

/** The membership is over, so nobody should be able to read the letters it was going to send. */
export function clearNetworkLetters(networkDir: string, member: string | null = null) {
  const folder = join(networkDir, 'sessions');
  if (!lstatSync(folder, { throwIfNoEntry: false })) return;
  repairPrivateStorage(folder, true, PURPOSE);
  const errors: unknown[] = [];
  for (const name of readdirSync(folder)) {
    if (name === member || !id.safeParse(name).success) continue;
    const directory = join(folder, name);
    try {
      repairPrivateStorage(directory, true, PURPOSE);
      const present = files.filter((name) =>
        lstatSync(join(directory, name), { throwIfNoEntry: false }),
      );
      try {
        for (const file of present) repairPrivateStorage(join(directory, file), false, PURPOSE);
        if (present.includes(STORE)) {
          const db = new DatabaseSync(join(directory, STORE));
          try {
            forgetUnsent(db);
          } finally {
            db.close();
          }
          continue;
        }
      } catch (error) {
        if (!(error instanceof UnsafePrivateStorage) && !damagedDatabase(error)) throw error;
      }
      for (const file of present) rmSync(join(directory, file), { force: true, recursive: true });
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Could not clear unsent letters.');
}

export function namedForAgent(
  directory: Pick<Directory, 'sessions' | 'spaces'>,
  owner: string,
  who: Principal,
  space: string,
  requested: readonly string[],
): string[] {
  if (
    who.via !== 'agent' ||
    who.person !== owner ||
    !directory.sessions.some(
      (s) => s.machine === who.device && s.session === who.session && s.space === space,
    )
  )
    return [];
  const members = new Set(directory.spaces.find(({ id }) => id === space)?.people ?? []);
  return [...new Set(requested.filter((person) => person !== owner && members.has(person)))];
}

export function createSessionLifecycle(d: Deps) {
  const audit = openAuditLog(join(d.dir, 'audit.jsonl'), { now: Date.now, onError: d.warn });
  const { identity, settings } = d;
  const desk = createDesk();
  const watchers = new Set<() => void>();
  const followers = new Set<(event: NetworkEvent | null) => void>();
  const links = createLinksReplaced(join(d.dir, 'links-replaced.json'));
  let followingLinks = true;
  let lastMachines = '';
  const announce = (event: NetworkEvent | null) => {
    if (
      followingLinks &&
      live &&
      (!event ||
        (event.t === 'directory' &&
          (event.changed.machines?.length || event.removed.machines.length)))
    ) {
      const seen = live.view.directory();
      if (seen) {
        try {
          // A heartbeat can update lastSeen without changing a candidate for the notice.
          const key = JSON.stringify([
            live.connection.keys.id,
            seen.machines.flatMap((m) =>
              m.access === 'owner' ? [[m.id, m.name, m.system, m.online]] : [],
            ),
          ]);
          if (lastMachines !== key) {
            const { owner, keys } = live.connection;
            followingLinks = links.connected(owner, keys.id, seen.machines);
            lastMachines = key;
          }
        } catch {
          followingLinks = false;
          d.warn();
        }
      }
    }
    notifyListeners(new Set([...followers].map((follow) => () => follow(event))), d.warn);
  };
  const notify = () => {
    notifyListeners(watchers, d.warn);
    announce(null);
    d.spacesChanged();
  };
  const handlers = new Map<string, Pick<Options, 'open' | 'resolve'>>();
  let live:
    | {
        connection: Connection;
        host: Host;
        db: DatabaseSync;
        off: () => void;
        tasks: ReturnType<typeof createTaskStore>;
        spaces: ReturnType<typeof createSpaces>;
        view: ReturnType<typeof createNetworkView>;
        tellDepartures(): void;
        confirmDepartureExit(session: string): void;
        agreements: ReturnType<typeof createAgreements>;
        /** Whether the Cloud answered the last time it was asked, and the connection held since. */
        cloud: { reached: boolean };
        agents: ReturnType<typeof createAgentNetwork>;
      }
    | undefined;
  let previousOwnerTimer: { member: string; check: Host['access']['ownerTimer'] } | undefined;
  let stopped = false;
  let pending = Promise.resolve();
  const machine = () => identity.connection()?.keys.id ?? null;
  function timerMembership() {
    if (live) return live.connection.keys.id;
    try {
      return identity.member();
    } catch {
      // Unreadable membership storage cannot tell the scheduler that this person signed out.
      return undefined;
    }
  }
  function ownerTimer(person: string, device: string) {
    return (
      live?.host.access.ownerTimer(person, device) ??
      (previousOwnerTimer?.member === timerMembership()
        ? previousOwnerTimer?.check(person, device)
        : undefined)
    );
  }
  const access: AccessCheck = {
    decide(who, action, on) {
      return live?.host.access.decide(who, action, on) ?? { ok: false, error: 'no_access' };
    },
    async apply(snapshot) {
      return live ? live.host.access.apply(snapshot) : { ok: false, error: 'signed_out' };
    },
    onChanged(cb) {
      watchers.add(cb);
      return () => {
        watchers.delete(cb);
      };
    },
  };
  function syncSpaces(spaces: ReturnType<typeof createSpaces>) {
    const { list, complete } = d.projects();
    void spaces.sync(list, complete);
  }
  const folder = join(d.dir, 'sessions');
  let kept: string | null | undefined;
  function forgetOthers() {
    const member = identity.member();
    if (member === undefined || member === kept) return;
    clearNetworkLetters(d.dir, member);
    kept = member;
  }
  function disconnect() {
    const old = live;
    if (!old) return;
    previousOwnerTimer = { member: old.connection.keys.id, check: old.host.access.ownerTimer };
    live = undefined;
    old.off();
    old.view.close();
    notify();
    old.spaces.close();
    const closing = Promise.all([old.agents.close(), old.host.close()]).finally(() =>
      old.db.close(),
    );
    pending = Promise.all([pending, closing]).then(() => {}, d.warn);
  }
  async function sync() {
    const connection = identity.connection();
    if (stopped || connection === live?.connection) return;
    disconnect();
    await pending;
    if (stopped) return;
    try {
      forgetOthers();
    } catch {
      d.notCleared();
    }
    if (
      !connection ||
      identity.connection() !== connection ||
      connection.signal.aborted ||
      live?.connection === connection
    )
      return;
    const engine = connection.keys.id;
    const directory = join(folder, engine);
    if (lstatSync(directory, { throwIfNoEntry: false })) {
      repairPrivateStorage(directory, true, PURPOSE);
      for (const file of files) {
        const path = join(directory, file);
        if (lstatSync(path, { throwIfNoEntry: false })) repairPrivateStorage(path, false, PURPOSE);
      }
    }
    const db = openPrivateDatabase(directory, STORE, PURPOSE);
    let spaces: ReturnType<typeof createSpaces> | undefined;
    let host: Host | undefined;
    let agents: ReturnType<typeof createAgentNetwork> | undefined;
    const offs: (() => void)[] = [];
    const off = () => {
      for (const forget of offs) forget();
    };
    try {
      const tasks = createTaskStore(db);
      const departures = createDepartures(db, d.startedSessions, d.stopDeparted, d.warn);
      offs.push(departures.close);
      function decideDeparture(id: string, choice: DepartureChoice) {
        if (live?.connection !== connection) return false;
        try {
          if (!departures.decide(id, choice)) return false;
          // Let the request queue record the answer before reconciling its open cards.
          queueMicrotask(tellDepartures);
          return true;
        } catch {
          d.warn();
          return false;
        }
      }
      function tellDepartures() {
        if (live?.connection !== connection) return;
        try {
          const seen = live.view.directory();
          if (seen) departures.rememberNames(seen.people);
          d.departures(departures.requests(), decideDeparture);
          departures.resumeStops();
        } catch {
          d.warn();
        }
      }
      const workers = createWorkerPresence(db, engine, d.agentWork.deliver, d.warn);
      offs.push(workers.close);
      function tellWorkers() {
        if (live?.connection !== connection) return;
        const seen = live.view.directory();
        if (!seen) return;
        try {
          // A current parent hears of it too, with or without a task between the two.
          const parents = seen.sessions.flatMap(
            ({ machine, session, openedBy, state, lastActivity }) =>
              openedBy?.machine === engine && state !== 'ended'
                ? [
                    {
                      kind: 'leads' as const,
                      from: openedBy,
                      to: { machine, session },
                      state: 'active' as const,
                      lastActivity,
                    },
                  ]
                : [],
          );
          workers.update(seen.machines, [...tasks.connections(), ...parents]);
        } catch {
          d.warn();
        }
      }
      const own = createSpaces({
        db,
        adopt: (name, was, signal) =>
          connection.cloud.call('POST spaces/adopt', {
            body: { name, ...(was ? { was } : {}) },
            signal,
          }),
        owner: connection.owner,
        create: d.createProject,
        claim: d.claimProject,
        rename: d.renameProject,
        remove: d.removeProject,
        changed() {
          host?.changed();
          d.spacesChanged();
        },
      });
      spaces = own;
      // The first report leaves as the host opens, and it must already say which space each session is in.
      syncSpaces(own);
      const agreements = createAgreements({
        db,
        owner: connection.owner,
        sees: (person, session) =>
          host?.access.sees(
            person,
            session === null
              ? { kind: 'machine', id: engine }
              : { kind: 'session', machine: engine, session },
          ) ?? false,
        unsaved: d.peopleUnsaved,
      });
      let reached = false;
      const reach = {
        get reached() {
          return reached;
        },
        set reached(next) {
          if (next === reached) return;
          reached = next;
          notifyListeners(watchers, d.warn);
          tellWithheld();
        },
      };
      const projectsOf = () => d.sessions().map(({ id, project }) => ({ id, project }));
      const placements = createPlacements({
        machine: engine,
        owner: connection.owner,
        agreements,
        sessions: projectsOf,
        spaceOf: own.id,
        projectFor: (space, spaces) =>
          own.forStart(space, spaces, () => live?.connection === connection),
        move: d.moveSession,
        report: () => host?.changed(),
      });
      let withheld = '';
      const tellWithheld = () => {
        const now = JSON.stringify([
          reached,
          projectsOf().map(({ id, project }) => {
            const space = project === null ? null : own.id(project);
            return space === null ? [] : agreements.gains(id, space);
          }),
        ]);
        if (now === withheld) return;
        withheld = now;
        d.spacesChanged();
      };
      host = createSessionHost({
        ...d,
        audit,
        db,
        desk,
        sessions: () =>
          d.sessions().map(({ project, ...session }) => {
            const space = project === null ? null : own.id(project);
            const agreed = space === null ? [] : agreements.agreeing(session.id, space, []);
            return { ...session, space, agreed };
          }),
        reported(sessions) {
          placements.arrived(sessions);
          follow();
        },
        issuer: connection.origin,
        keys: () => connection.cloudKeys(),
        owner: connection.owner,
        machine: engine,
        cloud: connection.cloud,
        accepted: departures.accepted,
        departureCandidates: departures.candidates,
        departureLimits: departures.limits,
        connect: (options) => connectNetworkPeer({ ...connection, ...options }),
        signedOut: () => {
          if (identity.connection() === connection) void identity.leave().catch(d.warn);
        },
        activeTask: (who, session) =>
          tasks.connected(
            { machine: who.device, session: who.session },
            { machine: engine, session },
          ),
        // The Cloud takes a task only from the machine that works on it, and refuses the whole report otherwise.
        connections: () => tasks.connections().filter(({ to }) => to.machine === engine),
        ownPort: (port) => {
          const url = new URL(connection.origin);
          return (
            ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
            port === Number(url.port || (url.protocol === 'https:' ? 443 : 80))
          );
        },
        resolve(frame, name, who) {
          if (frame.kind === 'agent') return agents?.resolve(frame, name, who) ?? null;
          return handlers.get(frame.kind)?.resolve(frame, name, who) ?? null;
        },
        open(channel, who, files) {
          const kind = channel.kind === 'rpc' ? channel.name : channel.kind;
          if (kind === 'agent' && agents) return agents.open(channel);
          const handler = handlers.get(kind);
          if (!handler) {
            channel.close('no_access');
            throw Error('Channel unavailable');
          }
          return handler.open(channel, who, files);
        },
      });
      const { peer } = host;
      agents = createAgentNetwork({
        ...d.agentWork,
        log: d.log,
        named(session, space) {
          const source = d.sessions().find(({ id }) => id === session);
          return source?.project && own.id(source.project) === space
            ? agreements.named(session, space)
            : [];
        },
        db,
        tasks,
        owner: connection.owner,
        targetName: (id) =>
          live?.view.directory()?.machines.find((machine) => machine.id === id)?.name,
        peer,
        access: host.access,
        confirmMailAccess: host.confirmAccess,
        cloud: connection.cloud,
        issuer: connection.origin,
        keys: connection.keys,
        certificate: connection.certificate,
        cloudKeys: connection.cloudKeys,
        changed() {
          host?.changed();
          tellWorkers();
          d.tasksChanged();
        },
        warn: d.warn,
      });
      offs.push(
        host.access.onChanged(() => {
          tellDepartures();
          notifyListeners(watchers, d.warn);
        }),
      );
      const view = createNetworkView({
        async read(signal) {
          const heard = own.reading();
          const said = placements.reported();
          const answer = await connection.cloud.call('GET directory', { signal });
          if (answer.ok && !signal.aborted) {
            void heard(answer.value.spaces);
            agreements.heard(answer.value);
            void placements.settle(answer.value, said).then(tellWithheld, d.warn);
          }
          // After who is in the spaces, so that nobody is asked about an old list.
          reach.reached = answer.ok;
          return answer;
        },
        peer,
        changed() {
          tellWorkers();
          tellDepartures();
          announce(null);
        },
      });
      function follow() {
        const seen = live?.view.directory();
        if (!seen || live?.connection !== connection) return;
        agreements.heard(seen);
        tellWithheld();
        if (placements.differs(seen)) live.view.load();
      }
      /** What could not be saved, on a full disk for example, must not end the engine: nothing catches a listener. */
      async function tried(work: () => void | Promise<void>) {
        try {
          await work();
        } catch {
          d.warn();
        }
      }
      // After the view's own, so that whoever hears of an event reads the list it made.
      offs.push(
        peer.onEvent((event) => {
          void tried(follow);
          if (event.t === 'directory') {
            void tried(() => own.told(event.changed.spaces ?? [], event.removed.spaces));
            tellWorkers();
            tellDepartures();
          }
          announce(event);
        }),
        peer.onState(() => {
          if (peer.state() !== 'online') reach.reached = false;
        }),
      );
      live = {
        connection,
        host,
        db,
        off,
        tasks,
        spaces,
        view,
        agreements,
        cloud: reach,
        agents,
        tellDepartures,
        confirmDepartureExit: departures.confirmExit,
      };
      connection.signal.addEventListener(
        'abort',
        () => {
          if (live?.connection === connection) disconnect();
        },
        { once: true },
      );
      notify();
    } catch (error) {
      off();
      spaces?.close();
      const closing = Promise.allSettled([agents?.close(), host?.close()]).then(() => db.close());
      pending = Promise.all([pending, closing]).then(() => {}, d.warn);
      await closing;
      throw error;
    }
  }
  const update = () => {
    void sync().catch(async (error: unknown) => {
      d.notOpened(error);
      const signal = identity.connection()?.signal;
      if (!signal || !storageCheckTimedOut(error)) return;
      await windowsCheckReady(signal);
      if (!signal.aborted) update();
    });
  };
  const unsubscribe = identity.onChange(update);
  update();
  /** What a start needs of the person who asks: the machine at Control and start, and to see the space. */
  function mayStart(who: Principal, space?: string) {
    const here = machine();
    return (
      here !== null &&
      access.decide(who, 'session.start', { kind: 'machine', id: here }).ok &&
      (space === undefined || access.decide(who, 'view', { kind: 'space', id: space }).ok)
    );
  }
  function mayManage(who: Principal) {
    const id = machine();
    return id !== null && access.decide(who, 'machine.settings', { kind: 'machine', id }).ok;
  }
  async function projectOf(who: Caller, space: string, guard: () => boolean) {
    const now = live;
    if (!now) return null;
    const { cloud } = now.connection;
    const heard = now.spaces.reading();
    const directory = await cloud.call('GET directory');
    if (live !== now) return null;
    if (directory.ok) now.agreements.heard(directory.value);
    now.cloud.reached = directory.ok;
    if (directory.ok) {
      const { spaces } = directory.value;
      void heard(spaces);
      return now.spaces.forStart(space, spaces, guard);
    }
    const known = who === 'local' && guard() ? now.spaces.projectOf(space) : null;
    if (known !== null) return known;
    throw new RpcFault('unavailable', 'server-unavailable');
  }
  /** An agent may open another in its space while the new agent waits for the owner's confirmation. */
  function besideItself(by: Principal | undefined, space: string) {
    if (by?.via !== 'agent') return false;
    return !!live?.view
      .directory()
      ?.sessions.some(
        (s) => s.machine === by.device && s.session === by.session && s.space === space,
      );
  }
  /**
   * Who would newly see a session in a project. `asking` is empty while the Cloud is away: work here goes on, and the
   * session stays out of the space until its owner was asked.
   */
  function placing(
    session: string | null,
    project: string,
    confirmed: readonly string[],
    by?: Principal,
  ): { asking: SpacePerson[]; agreed: string[] } {
    const space = live?.spaces.id(project) ?? null;
    if (!live || space === null) return { asking: [], agreed: [...confirmed] };
    const { agreements } = live;
    if (besideItself(by, space))
      return { asking: [], agreed: agreements.agreeing(null, space, confirmed) };
    const known = [...confirmed, ...(by ? [by.person] : [])];
    const gains = agreements.gains(session, space);
    const asks = live.cloud.reached && gains.some(({ id }) => !known.includes(id));
    return {
      // Everyone, not only who came since: the next answer agrees to exactly these.
      asking: asks ? gains.filter(({ id }) => id !== by?.person) : [],
      agreed: agreements.agreeing(session, space, known),
    };
  }
  const network: NetworkView = {
    self: () => (live ? { device: live.connection.keys.id, person: live.connection.owner } : null),
    networks: () => live?.view.networks() ?? null,
    onEvent(follow) {
      followers.add(follow);
      return () => {
        followers.delete(follow);
      };
    },
  };
  return {
    async clearLetters() {
      disconnect();
      await pending;
      clearNetworkLetters(d.dir);
      previousOwnerTimer = undefined;
      kept = null;
    },
    access,
    personMessage: (...args: Parameters<ReturnType<typeof createAgentNetwork>['personMessage']>) =>
      live?.agents.personMessage(...args),
    ownerTimer,
    timerAccess(person: string, device: string, session: string): boolean | 'unknown' {
      if (!settings.read().remoteAccess || timerMembership() === null) return false;
      if (live?.cloud.reached && live.host.peer.state() === 'online') {
        const verdict = live.host.access.decide({ person, device, via: 'client' }, 'type', {
          kind: 'session',
          machine: live.connection.keys.id,
          session,
        });
        if (verdict.ok) return true;
        if (verdict.error !== 'stale') return false;
        return ownerTimer(person, device) ?? 'unknown';
      }
      return ownerTimer(person, device) ?? 'unknown';
    },
    network,
    /** Another object for each connection. */
    cloud: () => live?.connection.cloud ?? null,
    spaceOf: (project: string) => live?.spaces.id(project) ?? null,
    placing,
    async confirmedForAgent(who: Principal, space: string, requested: readonly string[]) {
      const now = live;
      if (!now || who.via !== 'agent' || who.person !== now.connection.owner || !requested.length)
        return [];
      const answer = await now.connection.cloud.call('GET directory');
      if (!answer.ok || live !== now) return [];
      return namedForAgent(answer.value, now.connection.owner, who, space, requested);
    },
    /** It is in this project now, and these people may see it there. */
    placed(
      session: string,
      project: string | null,
      agreed: readonly string[],
      confirmed?: readonly string[],
    ) {
      const space = project === null ? null : live?.spaces.id(project);
      if (space) live?.agreements.agree(session, space, agreed, confirmed);
      else live?.agreements.forget(session);
      live?.host.changed();
      d.spacesChanged();
    },
    /** An agent opened another beside itself in a space. */
    openedBeside(session: string, opener: string, project: string) {
      const space = live?.spaces.id(project);
      if (!live || !space) return;
      const { agreements } = live;
      agreements.openedBeside(session, opener, space);
      live.host.changed();
      d.spacesChanged();
    },
    /** Who doesn't see it yet although they are in its space, because nobody agreed to that. */
    withheld(session: string, project: string): SpacePerson[] {
      const space = live?.spaces.id(project);
      return live && space ? live.agreements.gains(session, space) : [];
    },
    reached: () => live?.cloud.reached ?? false,
    machine,
    mayStart,
    mayManage,
    projectOf,
    isOwner: (person: string) => person === live?.connection.owner,
    started(session: string, person: string) {
      live?.host.activity.record(session, person, 'session-started');
      live?.host.changed();
    },
    stopped(session: string, person: string) {
      live?.host.activity.record(session, person, 'session-stopped');
    },
    projectsChanged() {
      if (live) syncSpaces(live.spaces);
    },
    /** Null while signed out. */
    agents(): AgentView | null {
      if (!live) return null;
      const { connection, view, agents } = live;
      return {
        machine: connection.keys.id,
        person: connection.owner,
        directory: view.directory,
        calls: agents.calls,
      };
    },
    personName: (person: string) =>
      live?.view.directory()?.people.find((entry) => entry.id === person)?.name,
    active: () => !!live && settings.read().remoteAccess,
    /** This computer's own windows. Without a connection nobody else can have control. */
    mayPaste: (session: string, who: Principal) =>
      live?.host.terminal.mayPaste(session, who) ?? false,
    holder: (session: string) => live?.host.terminal.holder(session) ?? null,
    desk: {
      showing(sessions: ReadonlySet<string>) {
        const added = desk.show(sessions);
        live?.host.terminal.deskChanged(added);
      },
      typed(session: string) {
        if (live?.host.terminal.typedHere(session) === false) return false;
        desk.typed(session);
        return true;
      },
      taken: (session: string) => live?.host.terminal.takenFromHere(session) ?? false,
      command(session: string, command: ControlCommand) {
        live?.host.terminal.commandHere(session, command);
      },
    },
    changed() {
      live?.tellDepartures();
      live?.host.changed();
    },
    asksChanged: () => live?.host.asksChanged(),
    settingsChanged: () => live?.host.settingsChanged(),
    ended(session: string) {
      if (!live) return;
      live.tasks.ended({ machine: live.connection.keys.id, session });
      live.confirmDepartureExit(session);
    },
    register(kind: string, handler: Pick<Options, 'open' | 'resolve'>) {
      if (handlers.has(kind)) throw Error('Duplicate channel handler');
      handlers.set(kind, handler);
      return () => handlers.delete(kind);
    },
    async close() {
      stopped = true;
      unsubscribe();
      disconnect();
      watchers.clear();
      followers.clear();
      handlers.clear();
      await pending;
    },
  };
}
