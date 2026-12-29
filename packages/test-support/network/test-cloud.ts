import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  type Grant,
  grant,
  type Level,
  permission,
  type Resource,
  type Role,
  SNAPSHOT_TYPE,
} from '@conduit/protocol/network/access';
import { CLOCK_SKEW_MS } from '@conduit/protocol/network/channel';
import {
  type Caller,
  type CloudAnswer,
  type CloudRoute,
  cloudRoutes,
} from '@conduit/protocol/network/cloud-api';
import { connectNetworkPeer } from '@conduit/protocol/network/connect-peer';
import type {
  Directory,
  MachineEntry,
  NetworkEvent,
  Preferences,
  SessionEntry,
  SpaceEntry,
} from '@conduit/protocol/network/directory';
import {
  ADMISSION_LIFETIME_MS,
  CERTIFICATE_LIFETIME_MS,
  CERTIFICATE_TYPE,
  type CloudKeys,
  challengeProof,
  type DeviceCertificate,
  type DeviceKeys,
  type DeviceKind,
  JOIN_LIFETIME_MS,
  type JoinState,
  type PublicJwk,
} from '@conduit/protocol/network/identity';
import { libraryRoutes } from '@conduit/protocol/network/library';
import type {
  MachineCapacity,
  MachineIcon,
  MachineLoad,
} from '@conduit/protocol/network/machine-facts';
import {
  MAIL_BATCH_BYTES,
  MAIL_BATCH_CONCURRENT,
  type MailBatch,
} from '@conduit/protocol/network/mail-batch';
import type { NetworkPeer, NetworkPeerOptions } from '@conduit/protocol/network/peer';
import {
  admissionRenewal,
  CLIENT_CONNECTIONS,
  relayDevice,
  relayFrame,
  relayLogin,
  relayTopics,
} from '@conduit/protocol/network/relay';
import {
  httpStatus,
  type NetworkErrorCode,
  type NetworkResult,
  SNAPSHOT_CHARS,
} from '@conduit/protocol/network/result';
import {
  MAIL_LIFETIME_MS,
  MAILBOX_BYTES,
  MAILBOX_LETTERS,
  type SealedMail,
  type SessionAddress,
} from '@conduit/protocol/network/tasks';
import {
  signJws,
  verifyChallengeProof,
  verifyEngineRemoval,
  verifyRegistration,
} from '@conduit/protocol/network/verify';
import { samePublicKey } from '@conduit/protocol/public-key';
import { parseStrictJson } from '@conduit/protocol/strict-json';
import { Aedes, type Client } from 'aedes';
import memory from 'aedes-persistence';
import { calculateJwkThumbprint, decodeJwt, exportJWK } from 'jose';
import { createWebSocketStream, WebSocketServer } from 'ws';
import { z } from 'zod';
import { observePeerWork } from './peer-work';

const BODY_CHARS = 16 * 1024 * 1024;
const FRAME_BYTES = 960 * 1024;
const CHALLENGE_LIFETIME_MS = 60_000;
const OFFLINE_AFTER_MS = 45_000;
const LOAD_WANTED_MS = 15_000;
const LOAD_ASK_AGAIN_MS = 10_000;
const LOAD_SERVED_MS = 20_000;
const LOAD_KEPT_MS = 60_000;
const DEVICES_MAX = 50;
const REPORT_SESSIONS = 1000;
const REPORT_CONNECTIONS = 20_000;
const SPACES_MAX = 125;
const SEALED = /^[\w-]+\.\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/;
const secret = () => randomBytes(32).toString('base64url');

export type TestPerson = { id: string; name: string; email: string; network: string };
export type TestDevice = {
  id: string;
  person: string;
  kind: DeviceKind;
  name: string;
  keys: DeviceKeys;
  sign: PublicJwk;
  encrypt: PublicJwk;
};
export type TestSpace = {
  id: string;
  network: string;
  name: string;
  owner: string;
  people: string[];
  sessions: SessionAddress[];
};

type System = 'linux' | 'darwin' | 'win32';
type Device = Omit<TestDevice, 'keys'> & {
  system: System | null;
  version: string;
  form: 'full' | 'lite';
  serials: Map<string, number>;
  certificate: string | null;
  revoked: boolean;
  /** Set by `goOffline`: the relay refuses this device until `goOnline`. */
  unplugged: boolean;
  lastSeen: number;
  beat: Beat | null;
  beatAt: number | null;
  wasOnline: boolean;
  added: number | null;
  icon: MachineIcon | null;
  capacity: MachineCapacity | null;
};
type HeartbeatBody = z.output<(typeof cloudRoutes)['POST heartbeat']['body']>;
type Beat = Pick<HeartbeatBody, 'machine' | 'sessions' | 'connections'>;
type BeatSession = Beat['sessions'][number];
type EngineAsk = z.output<(typeof cloudRoutes)['POST join']['body']>;
type ClientAsk = z.output<(typeof cloudRoutes)['POST devices']['body']>;
type Socket = {
  proof: string;
  client: Client;
  epoch: string;
  token: string;
  /** Devices whose frames reached this connection, to be told when it ends. */
  senders: Set<string>;
};

class Refusal extends Error {
  constructor(readonly code: NetworkErrorCode) {
    super(code);
  }
}
const refuse = (code: NetworkErrorCode): never => {
  throw new Refusal(code);
};

type Request<Route extends CloudRoute> = {
  caller: Caller | null;
  session: string | null;
  address: string;
  params: Record<string, string>;
  body: z.output<(typeof cloudRoutes)[Route]['body']>;
};
type Handlers = {
  [Route in CloudRoute]?: (
    request: Request<Route>,
  ) => CloudAnswer<Route> | Promise<CloudAnswer<Route>>;
};

/** Routes in order of how exact they are, so `mail/returned` is never read as a parameter. */
const patterns = (Object.keys(cloudRoutes) as CloudRoute[])
  .map((route) => {
    const [method, path] = route.split(' ');
    const names = [...path.matchAll(/:(\w+)/g)].map((match) => match[1]);
    return { route, method, names, match: new RegExp(`^${path.replace(/:\w+/g, '([^/]+)')}$`) };
  })
  .sort((a, b) => a.names.length - b.names.length);

async function generate(name: 'ECDSA' | 'ECDH') {
  const pair = await crypto.subtle.generateKey(
    { name, namedCurve: 'P-256' },
    false,
    name === 'ECDSA' ? ['sign', 'verify'] : ['deriveBits'],
  );
  const { x = '', y = '' } = await exportJWK(pair.publicKey);
  return { key: pair.privateKey, jwk: { kty: 'EC', crv: 'P-256', x, y } as const };
}

export type TestCloud = Awaited<ReturnType<typeof createTestCloud>>;

/**
 * Conduit Cloud for tests, on 127.0.0.1: real HTTP, a real relay and real signatures, with everything it knows
 * in memory. It checks requests and answers against `cloudRoutes`, and refuses what the real one refuses.
 * Changes to networks, roles, invites and passkeys use separate fixtures.
 */
export async function createTestCloud(
  options: {
    clientOrigins?: string[];
    /** False leaves out the refusals the relay sends unasked, as if one were lost. */
    tellsWhenGone?: boolean;
    /** How long certificates last, for a test that has to see one end. */
    certificateMs?: number;
    /** False leaves a socket open when its admission has ended. */
    closesExpired?: boolean;
    /** Slow a real HTTP reply, including while the test clock is paused. */
    beforeReply?: (request: IncomingMessage) => Promise<void>;
    observeWork?: boolean;
  } = {},
) {
  let offset = 0;
  let work: ReturnType<typeof observePeerWork> | null = null;
  const publishing = new WeakMap<Client, Map<number, () => void>>();
  const certificateMs = options.certificateMs ?? CERTIFICATE_LIFETIME_MS;
  /** Publishes the relay has taken and not acknowledged, while it is stalled. */
  let stalled: { device: string; held: (() => void)[] } | null = null;
  const relayed = { frames: 0, bytes: 0, refused: 0, waiting: 0 };
  let relayDelayMs = 0;
  let observeRelay: ((from: string, to: string, at: number) => void) | undefined;
  let available = true;
  let losing = 0;
  /** Set by `unknownTo`. */
  const unknown = new Map<string, string>();
  /** An epoch is a new UUID for each connection. A second use would make old frames valid again. */
  const epochs = new Set<string>();
  const clock = () => Date.now() + offset;
  const signing = await generate('ECDSA');
  const kid = await calculateJwkThumbprint(signing.jwk);
  const cloudKeys: CloudKeys = { keys: [{ ...signing.jwk, kid }] };
  const issue = (payload: unknown, type: string) => signJws(payload, type, signing.key, kid);

  const people = new Map<string, TestPerson>();
  const roles = new Map<string, Role[]>();
  const assigned = new Map<string, string>();
  const accessRequests = new Map<
    string,
    {
      owner: string;
      network: string;
      request: { id: string; from: string; on: Resource; at: number; level?: Level };
    }
  >();
  function requestNetwork(person: string, owner: string, level?: Level) {
    return [...members].find(([network, people]) => {
      if (!people.has(person) || !people.has(owner)) return false;
      if (!level) return true;
      const chosen = assigned.get(`${network}:${person}`);
      const role = roles
        .get(network)
        ?.find((r) => (chosen ? r.id === chosen : r.name === 'Member'));
      return !!role && best([role.maxLevel, level]) === role.maxLevel;
    })?.[0];
  }
  const invitations = new Map<
    string,
    { owner: TestPerson; expiresAt: number; joined?: string; declined?: string }
  >();
  function invitation(token: string) {
    const invite = invitations.get(token);
    if (!invite || invite.expiresAt <= clock()) return refuse('expired');
    return invite;
  }
  const suspendedMembers = new Map<string, Set<string>>();
  let signMemberships = true;
  const members = new Map<string, Set<string>>();
  const brought = new Map<string, Set<string>>();
  function roleOf(network: string, person: string) {
    if (!members.get(network)?.has(person)) return;
    const chosen = assigned.get(`${network}:${person}`);
    return roles
      .get(network)
      ?.find((role) =>
        chosen
          ? role.id === chosen
          : role.name === (people.get(person)?.network === network ? 'Owner' : 'Member'),
      );
  }
  function withdrawBrought(network: string, person: string) {
    const listed = brought.get(network);
    if (listed) for (const id of listed) if (devices.get(id)?.person === person) listed.delete(id);
  }
  const devices = new Map<string, Device>();
  const loads = new Map<string, { load: MachineLoad; at: number }>();
  const loadAsks = new Map<string, { asked: number; told: number | null }>();
  const spaces = new Map<string, TestSpace>();
  const deletedSpaces = new Map<string, string>();
  const createdSpaces = new Map<string, { digest: string; created: number }>();
  let grants: Grant[] = [];
  const preferences = new Map<string, Preferences>();
  const challenges = new Map<string, { device: string; nonce: string; expiresAt: number }>();
  const tokens = new Map<string, { device: string; expiresAt: number }>();
  const browsers = new Map<string, { person: string; device: string | null }>();
  const joins = new Map<
    string,
    {
      secret: string;
      ask: EngineAsk;
      address: string;
      startedAt: number;
      expiresAt: number;
      state: JoinState;
    }
  >();
  const desktops = new Map<
    string,
    {
      challenge: string;
      client: ClientAsk;
      engine: EngineAsk | null;
      expiresAt: number;
      approved: { code: string; person: string } | null;
      tries: number;
      finished?: { devices: Device[]; reply: Promise<{ client: string; engine: string | null }> };
    }
  >();
  const mail = new Map<string, SealedMail & { from: string }>();
  const lettersOf = (machine: string) => [...mail.values()].filter((item) => item.to === machine);
  /** As much as one answer of the Cloud holds. */
  function page(letters: ReturnType<typeof lettersOf>) {
    let bytes = 0;
    const end = letters.findIndex((item, i) => {
      bytes += JSON.stringify(item).length + 1;
      return i > 0 && bytes > 4 * 1024 * 1024;
    });
    return letters.slice(0, end < 0 ? 1000 : end);
  }
  type Outcome = 'key_changed' | 'expired' | 'removed' | 'delivered' | 'refused';
  const returned = new Map<string, { from: string; to: string; why: Outcome }>();
  const activity: unknown[] = [];
  const requests: string[] = [];
  const failures = new Map<CloudRoute, NetworkErrorCode>();
  const sockets = new Map<string, Socket>();
  const peers = new Set<NetworkPeer>();
  let revision = 1;
  let origin = '';

  // Access

  const levels: Level[] = ['view', 'control', 'control-start'];
  const best = (found: Level[]) =>
    found.length ? levels[Math.max(...found.map((level) => levels.indexOf(level)))] : null;
  function accessTo(person: string, engine: Device, session?: string, agent = false) {
    if (engine.person === person) return 'owner' as const;
    const found = grants
      .filter((g) => g.to === person && (!agent || g.agentsToo))
      .filter((g) => {
        if (g.on.kind === 'machine') return g.on.id === engine.id;
        if (g.on.kind === 'space') {
          const space = spaces.get(g.on.id);
          return space?.sessions.some(
            (s) => s.machine === engine.id && (session === undefined || s.session === session),
          );
        }
        return g.on.machine === engine.id && (session === undefined || g.on.session === session);
      })
      .map((g) => g.level);
    for (const space of spaces.values()) {
      const shared = membersOf(space).has(person);
      const inside = space.sessions.some(
        (s) => s.machine === engine.id && (session === undefined || s.session === session),
      );
      if (shared && inside && !agent) found.push('view');
    }
    return best(found);
  }
  /** Of a machine as a whole. A grant on a session or a space in it gives none. */
  const machineAccess = (person: string, engine: Device) =>
    engine.person === person
      ? ('owner' as const)
      : best(
          grants
            .filter((g) => g.to === person && g.on.kind === 'machine' && g.on.id === engine.id)
            .map((g) => g.level),
        );
  const membersOf = (space: TestSpace) =>
    new Set([
      space.owner,
      ...space.people,
      ...grants.flatMap((g) => (g.on.kind === 'space' && g.on.id === space.id ? [g.to] : [])),
    ]);
  const agreedTo = (space: TestSpace, owner: string, people: readonly string[]) =>
    [...membersOf(space)].every((person) => person === owner || people.includes(person));
  const holding = (at: SessionAddress) =>
    [...spaces.values()].find((space) =>
      space.sessions.some((s) => s.machine === at.machine && s.session === at.session),
    );
  function takeOut(at: SessionAddress) {
    const space = holding(at);
    if (space)
      space.sessions = space.sessions.filter(
        (s) => s.machine !== at.machine || s.session !== at.session,
      );
  }
  const addressKey = (at: SessionAddress) => `${at.machine}/${at.session}`;
  /** The space each session was taken out of, until its machine says otherwise. See apps/cloud/directory/heartbeat.ts. */
  const withdrawn = new Map<string, string>();
  /** Whoever isn't its owner or was never given control doesn't have it. */
  function controls(person: string | null, engine: Device, session: string) {
    return (
      person === engine.person ||
      grants.some(
        ({ to, level, on }) =>
          to === person &&
          level.startsWith('control') &&
          ((on.kind === 'machine' && on.id === engine.id) ||
            (on.kind === 'session' && on.machine === engine.id && on.session === session)),
      )
    );
  }
  function place(
    engine: Device,
    before: readonly BeatSession[],
    now: readonly BeatSession[],
    agreed: ReadonlyMap<string, readonly string[]>,
  ) {
    for (const { session } of before)
      if (!now.some((s) => s.session === session)) takeOut({ machine: engine.id, session });
    for (const { session, space } of now) {
      const at = { machine: engine.id, session };
      const prior = before.find((s) => s.session === session);
      if (prior && prior.space !== space && holding(at)?.id !== space) takeOut(at);
      const out = withdrawn.get(addressKey(at));
      if (out !== space) withdrawn.delete(addressKey(at));
      const target = space ? spaces.get(space) : undefined;
      if (!target || holding(at) || out === space || !membersOf(target).has(engine.person))
        continue;
      if (agreedTo(target, engine.person, agreed.get(session) ?? [])) target.sessions.push(at);
    }
  }
  function reaches(from: Device, to: Device): boolean {
    if (to.kind !== 'engine') return false;
    return accessTo(from.person, to, undefined, from.kind === 'engine') !== null;
  }
  /** A path carries both ways, or an engine could never answer. It doesn't depend on who is online. */
  function hasPath(from: Device, to: Device): boolean {
    return from.person === to.person || reaches(from, to) || reaches(to, from);
  }
  const canRoute = (from: Device, to: Device | undefined): to is Device =>
    to !== undefined && !from.revoked && !to.revoked && hasPath(from, to);

  // Relay

  const authenticate = (token: string) => {
    const entry = tokens.get(token);
    const device = entry && entry.expiresAt > clock() ? devices.get(entry.device) : undefined;
    return device && !device.revoked ? device : undefined;
  };
  function live(id: string): Socket | undefined {
    const socket = sockets.get(id);
    const admitted =
      options.closesExpired === false || authenticate(socket?.token ?? '')?.id === relayDevice(id);
    return socket && !socket.client.closed && admitted ? socket : undefined;
  }
  function active(device: string) {
    return [...sockets.keys()]
      .filter((id) => relayDevice(id) === device)
      .flatMap((id) => live(id) ?? []);
  }
  const broker = new Aedes({
    // See apps/cloud/relay.ts: sessions are clean, so there is never a stored packet to clear.
    persistence: Object.assign(memory(), { outgoingClearMessageId: async () => {} }),
    concurrency: 16,
    maximumPacketSize: 1024 * 1024,
    maxSubscriptions: 2,
    drainTimeout: 60_000,
    preConnect(_client, packet, done) {
      done(null, packet.protocolVersion === 4 && packet.clean === true && !packet.will);
    },
    authenticate(client, user, password, done) {
      const token = password?.toString('utf8') ?? '';
      const device = authenticate(token);
      const login = relayLogin(client.id, user);
      if (
        !device ||
        !login ||
        device.id !== login.device ||
        device.unplugged ||
        (login.connection && device.kind !== 'client') ||
        epochs.has(login.epoch)
      )
        return done(null, false);
      const previous = sockets.get(client.id);
      if (
        previous
          ? login.previous.length && !login.previous.includes(previous.epoch)
          : active(device.id).length >= CLIENT_CONNECTIONS
      )
        return done(
          Object.assign(new Error('Connection limit'), { returnCode: 2 as const }),
          false,
        );
      epochs.add(login.epoch);
      sockets.set(client.id, {
        client,
        proof: login.proof,
        epoch: login.epoch,
        token,
        senders: new Set(),
      });
      if (previous) farewell(client.id, previous, 'stale');
      done(null, true);
    },
    authorizeSubscribe(client, subscription, done) {
      const own = [relayTopics.inbox(client.id), relayTopics.notices(relayDevice(client.id))];
      const allowed = live(client.id)?.client === client && own.includes(subscription.topic);
      done(null, allowed && subscription.qos <= 1 ? subscription : null);
    },
    authorizePublish(client, packet, answer) {
      const done: typeof answer = (error) => {
        const release = () => {
          if (work && !error && client && packet.messageId !== undefined) {
            const current = publishing.get(client) ?? new Map();
            publishing.set(client, current);
            current.get(packet.messageId)?.();
            current.set(packet.messageId, work.start(`MQTT publish ${packet.topic}`));
          }
          answer(error);
        };
        if (stalled && client && stalled.device === relayDevice(client.id))
          stalled.held.push(release);
        else release();
      };
      const socket = client && live(client.id);
      if (!client || socket?.client !== client || packet.retain || packet.qos !== 1)
        return done(new Error('not authorized'));
      try {
        const bytes = Buffer.from(packet.payload);
        if (bytes.length > FRAME_BYTES) return done(new Error('limit'));
        const body = parseStrictJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (packet.topic === relayTopics.admission(relayDevice(client.id))) {
          const { token, proof } = admissionRenewal.parse(body);
          if (authenticate(token)?.id !== relayDevice(client.id))
            return done(new Error('not authorized'));
          socket.token = token;
          socket.proof = proof;
          return done(null);
        }
        const frame = relayFrame.parse(body);
        const [, target] = /^v2\/to\/([^/]+)$/.exec(packet.topic) ?? [];
        const from = devices.get(relayDevice(client.id));
        if (!target || !from || frame.senderEpoch || frame.from !== relayDevice(client.id))
          return done(new Error('not authorized'));
        const to = devices.get(target);
        const receivers = active(target);
        const there = receivers.find((s) => s.epoch === frame.epoch);
        const why = !canRoute(from, to)
          ? 'no_access'
          : !receivers.length
            ? 'machine_offline'
            : !there
              ? 'stale'
              : null;
        if (why) {
          relayed.refused++;
          turnBack(client.id, { refused: why, to: target, epoch: frame.epoch });
          // Accepted from the sender, delivered to nobody: an error here would close the sender's socket.
          packet.topic = 'v2/refused';
        } else if (losing > 0) {
          losing--;
          packet.topic = 'v2/lost';
        } else if (there) {
          packet.topic = relayTopics.inbox(there.client.id);
          if (client.id !== frame.from)
            packet.payload = Buffer.from(JSON.stringify({ ...frame, senderEpoch: socket.epoch }));
          there.senders.add(client.id);
          relayed.frames++;
          relayed.bytes += bytes.length;
          socket.senders.add(there.client.id);
          if (relayDelayMs) {
            relayed.waiting++;
            setTimeout(() => {
              relayed.waiting--;
              observeRelay?.(from.id, target, Date.now());
              done(null);
            }, relayDelayMs);
            return;
          }
          observeRelay?.(from.id, target, Date.now());
        }
        done(null);
      } catch {
        done(new Error('invalid'));
      }
    },
    authorizeForward(client, packet) {
      if (live(client.id)?.client !== client) return null;
      work?.forwarding(client.id, packet.topic);
      return packet;
    },
  });
  broker.on('publish', (packet, client) => {
    if (!client || packet.messageId === undefined) return;
    const pending = publishing.get(client);
    pending?.get(packet.messageId)?.();
    pending?.delete(packet.messageId);
  });
  broker.on('clientDisconnect', (client) => {
    work?.disconnected(client.id);
    for (const finish of publishing.get(client)?.values() ?? []) finish();
    publishing.delete(client);
  });
  function publish(topic: string, value: unknown) {
    const payload = Buffer.from(JSON.stringify(value));
    const finish = work?.start(`MQTT publish ${topic}`);
    broker.publish({ cmd: 'publish', topic, payload, qos: 1, retain: false, dup: false }, () => {
      finish?.();
    });
  }
  type Turned = 'stale' | 'machine_offline' | 'no_access';
  function turnBack(sender: string, refusal: { refused: Turned; to: string; epoch: string }) {
    publish(relayTopics.inbox(sender), refusal);
  }
  function farewell(device: string, socket: Socket, refused: Turned) {
    for (const sender of options.tellsWhenGone === false ? [] : socket.senders)
      if (live(sender)) turnBack(sender, { refused, to: relayDevice(device), epoch: socket.epoch });
    socket.client.close();
  }
  function hangUp(device: string, refused: Turned) {
    const socket = sockets.get(device);
    if (!socket) return;
    sockets.delete(device);
    farewell(device, socket, refused);
  }
  broker.on('clientDisconnect', (client) => {
    if (sockets.get(client.id)?.client === client) hangUp(client.id, 'machine_offline');
  });
  function notifyRequestCount(person: string) {
    const count = [...accessRequests.values()].filter((row) => row.owner === person).length;
    for (const device of devicesOf(person)) notify(device.id, { t: 'requests', count });
  }

  function notify(device: string, event: NetworkEvent) {
    if (active(device).length) publish(relayTopics.notices(device), event);
  }
  const devicesOf = (person: string) =>
    [...devices.values()].filter((device) => device.person === person && !device.revoked);

  /** Everything that follows from time passing or access changing, in one place. */
  function settle() {
    const now = clock();
    for (const [id, page] of reports) if (page.at <= now - 60_000) reports.delete(id);
    for (const [id, sample] of loads) if (sample.at <= now - LOAD_KEPT_MS) loads.delete(id);
    for (const [id, mark] of loadAsks) if (mark.asked <= now - LOAD_KEPT_MS) loadAsks.delete(id);
    for (const [id, entry] of createdSpaces)
      if (entry.created <= now - 90 * 86400000) createdSpaces.delete(id);
    for (const [id, socket] of sockets) {
      if (!live(id)) {
        hangUp(id, devices.get(relayDevice(id))?.revoked ? 'no_access' : 'machine_offline');
        continue;
      }
      const here = devices.get(relayDevice(id));
      for (const sender of socket.senders) {
        const there = devices.get(relayDevice(sender));
        if (here && there && canRoute(there, here)) continue;
        socket.senders.delete(sender);
        turnBack(sender, { refused: 'no_access', to: relayDevice(id), epoch: socket.epoch });
      }
    }
    for (const [id, item] of mail) {
      const from = devices.get(item.from);
      const to = devices.get(item.to);
      const why =
        item.expiresAt <= now
          ? 'expired'
          : !from || !to || !canRoute(from, to)
            ? 'removed'
            : (to.serials.get(item.keySerial) ?? 0) <= now
              ? 'key_changed'
              : null;
      if (!why) continue;
      const batch = batchesByLetter.get(id);
      if (batch && why !== 'key_changed') {
        finishBatch(batch, why);
        continue;
      }
      mail.delete(id);
      returned.set(id, { from: item.from, to: item.to, why });
      notify(item.from, { t: 'mail' });
    }
    for (const [id, batch] of batches) {
      if (batch.expiresAt > now) continue;
      finishBatch(batch, 'expired');
      batches.delete(id);
      for (const part of batch.ids) batchesByLetter.delete(part);
    }
    let presenceChanged = false;
    for (const engine of devices.values()) {
      if (engine.kind !== 'engine' || isOnline(engine) === engine.wasOnline) continue;
      presenceChanged = true;
      engine.wasOnline = isOnline(engine);
      for (const device of devices.values())
        if (device.kind === 'client' && accessTo(device.person, engine))
          notify(device.id, {
            t: 'presence',
            machine: engine.id,
            online: engine.wasOnline,
            at: now,
          });
    }
    if (presenceChanged) notifyDirectory(false);
  }
  function changed(access: boolean) {
    settle();
    notifyDirectory(access);
  }
  function notifyDirectory(access: boolean) {
    revision++;
    for (const device of devices.values()) {
      if (access && device.kind === 'engine') notify(device.id, { t: 'access', revision });
      // `from` is never a revision anyone holds, so every reader fetches the directory again.
      notify(device.id, {
        t: 'directory',
        from: revision,
        to: revision,
        changed: {},
        removed: { machines: [], sessions: [], spaces: [], people: [], networks: [] },
      });
    }
  }
  const isOnline = (engine: Device) =>
    !engine.revoked && engine.beatAt !== null && engine.beatAt + OFFLINE_AFTER_MS > clock();

  // Documents

  async function signCertificate(
    device: Device,
    over: Partial<DeviceCertificate> = {},
  ): Promise<string> {
    const serial = randomUUID();
    if (Object.keys(over).length === 0) {
      for (const [id, until] of device.serials) {
        if (until <= clock()) device.serials.delete(id);
        else if (until === Infinity) device.serials.set(id, clock() + MAIL_LIFETIME_MS);
      }
      device.serials.set(serial, Infinity);
    }
    const { id, person, kind, sign, encrypt } = device;
    const iat = clock();
    const exp = iat + certificateMs;
    return issue(
      { iss: origin, sub: id, person, kind, sign, encrypt, iat, exp, serial, ...over },
      CERTIFICATE_TYPE,
    );
  }
  /** Only on enrolment and on the certificate route: nothing else makes a certificate live longer. */
  async function renewCertificate(device: Device): Promise<string> {
    device.certificate = await signCertificate(device);
    return device.certificate;
  }
  const lastCertificate = (device: Device) => device.certificate ?? refuse('not_found');
  function snapshotOf(engine: Device): Promise<string> {
    const here = [...spaces.values()].flatMap((space) => {
      const sessions = space.sessions.filter((s) => s.machine === engine.id).map((s) => s.session);
      const invited = grants
        .filter((g) => g.on.kind === 'space' && g.on.id === space.id)
        .map((g) => g.to);
      return sessions.length || space.owner === engine.person
        ? [
            {
              id: space.id,
              people: [...new Set([space.owner, ...space.people, ...invited])],
              sessions,
            },
          ]
        : [];
    });
    const assigned = here.filter((s) => s.sessions.length);
    const ids = new Set(assigned.map((s) => s.id));
    const about = (on: Resource) =>
      on.kind === 'machine'
        ? on.id === engine.id
        : on.kind === 'session'
          ? on.machine === engine.id
          : ids.has(on.id);
    const claims = {
      iss: origin,
      engine: engine.id,
      owner: engine.person,
      revision,
      grants: grants.filter((g) => about(g.on)),
      spaces: assigned,
      ownerMembers: undefined as { network: string; people: string[] } | undefined,
      ownDevices: devicesOf(engine.person).flatMap(({ id }) =>
        id === unknown.get(engine.id) ? [] : [id],
      ),
      revokedDevices: [...devices.values()].filter((d) => d.revoked).map((d) => d.id),
      issuedAt: clock(),
    };
    let remaining =
      Math.floor((SNAPSHOT_CHARS * 3) / 4) - 1024 - Buffer.byteLength(JSON.stringify(claims));
    const ownNetwork = people.get(engine.person)?.network ?? '';
    const homeMembers = [
      ...new Set([...(members.get(ownNetwork) ?? []), ...(suspendedMembers.get(ownNetwork) ?? [])]),
    ];
    const ownerMembers = { network: ownNetwork, people: homeMembers };
    const membershipBytes = Buffer.byteLength(JSON.stringify({ ownerMembers }));
    if (
      signMemberships &&
      ownNetwork &&
      homeMembers.length <= 1000 &&
      membershipBytes <= remaining
    ) {
      claims.ownerMembers = ownerMembers;
      remaining -= membershipBytes;
    }
    const empty = here
      .filter((s) => !s.sessions.length)
      .sort(
        (a, b) =>
          Number(b.people.length > 1) - Number(a.people.length > 1) || a.id.localeCompare(b.id),
      );
    for (const space of empty) {
      if (assigned.length >= 1000 || remaining <= 0) break;
      const extra = grants.filter((g) => g.on.kind === 'space' && g.on.id === space.id);
      const bytes = Buffer.byteLength(JSON.stringify([space, ...extra]));
      if (bytes > remaining || claims.grants.length + extra.length > 5000) continue;
      remaining -= bytes;
      assigned.push(space);
      claims.grants.push(...extra);
    }
    return issue(claims, SNAPSHOT_TYPE);
  }
  const spaceView = (space: TestSpace): SpaceEntry => ({
    id: space.id,
    network: space.network,
    name: space.name,
    owner: space.owner,
    people: [...membersOf(space)],
  });
  function directoryFor(me: string): Directory {
    const networks = [...people.values()].filter((p) => members.get(p.network)?.has(me));
    const together = new Set(networks.flatMap((p) => [...(members.get(p.network) ?? [])]));
    const locked = new Set(
      networks.flatMap(({ network }) =>
        roleOf(network, me)?.permissions.includes('people.see-all')
          ? [...(brought.get(network) ?? [])]
          : [],
      ),
    );
    const machines: MachineEntry[] = [];
    const sessions: SessionEntry[] = [];
    for (const engine of devices.values()) {
      if (engine.kind !== 'engine' || engine.revoked) continue;
      const { id, person: owner, name } = engine;
      const access = machineAccess(me, engine);
      if (access)
        machines.push({
          id,
          owner,
          name,
          system: engine.system ?? 'linux',
          form: engine.form,
          version: engine.version,
          online: isOnline(engine),
          lastSeen: engine.beatAt ?? 0,
          remoteAccess: engine.beat?.machine.remoteAccess ?? true,
          access,
          agents: engine.beat?.machine.agents ?? [],
          ...(access === 'owner' &&
            engine.beat?.machine.asks && { asks: engine.beat.machine.asks }),
        });
      else if (locked.has(id)) machines.push({ id, owner, name, access: 'locked' });
      for (const { refused, asks, ...session } of engine.beat?.sessions ?? []) {
        if (refused?.includes(me)) continue;
        const level = accessTo(me, engine, session.session);
        if (!level) continue;
        const space = holding({ machine: id, session: session.session });
        const visible = space && membersOf(space).has(me) ? space.id : null;
        const agents = accessTo(me, engine, session.session, true);
        sessions.push({
          ...session,
          ...(level !== 'view' && asks && { asks }),
          space: visible,
          machine: id,
          access: level,
          ...(agents && { agents }),
          ...(!access && {
            machineName: engine.beat?.machine.name ?? name,
            online: isOnline(engine),
          }),
        });
      }
    }
    const seen = new Set(sessions.map((s) => `${s.machine}/${s.session}`));
    const known = (at: SessionAddress) => seen.has(`${at.machine}/${at.session}`);
    return {
      revision,
      me,
      networks: networks.map((p) => ({ id: p.network, name: `${p.name}’s network`, owner: p.id })),
      machines,
      sessions,
      connections: [...devices.values()]
        .flatMap((engine) => (engine.revoked ? [] : (engine.beat?.connections ?? [])))
        .filter((link) => known(link.from) && known(link.to)),
      spaces: [...spaces.values()]
        .filter((space) => space.owner === me || space.people.includes(me))
        .map(spaceView),
      people: [...people.values()]
        .filter((p) => together.has(p.id))
        .map((p) => ({
          id: p.id,
          name: p.name,
          email: p.email,
          roles: networks.flatMap((owner) => {
            if (!members.get(owner.network)?.has(p.id)) return [];
            const role = roleOf(owner.network, p.id);
            return role ? [{ network: owner.network, role: role.id }] : [];
          }),
          lastSeen: Math.max(0, ...devicesOf(p.id).map((device) => device.lastSeen)),
        })),
    };
  }

  // Devices

  function enroll(
    person: string,
    kind: DeviceKind,
    ask: Omit<ClientAsk, 'proof'> & { form?: 'full' | 'lite' },
  ): Device {
    const same = [...devices.values()].find((d) => d.sign.x === ask.sign.x && !d.revoked);
    if (same) {
      if (same.person !== person || same.kind !== kind) return refuse('conflict');
      // A certificate for the key it had would leave it unable to open anything.
      return samePublicKey(same.encrypt, ask.encrypt) ? same : refuse('conflict');
    }
    if (samePublicKey(ask.sign, ask.encrypt)) return refuse('invalid');
    if (devicesOf(person).length >= DEVICES_MAX) return refuse('limit');
    const device: Device = {
      id: randomUUID(),
      person,
      kind,
      name: ask.name,
      sign: ask.sign,
      encrypt: ask.encrypt,
      system: ask.system,
      version: ask.version,
      form: ask.form ?? 'full',
      serials: new Map(),
      certificate: null,
      revoked: false,
      unplugged: false,
      lastSeen: clock(),
      beat: null,
      beatAt: null,
      wasOnline: false,
      added: kind === 'engine' ? clock() : null,
      icon: null,
      capacity: null,
    };
    devices.set(device.id, device);
    for (const other of devicesOf(person))
      if (other !== device) notify(other.id, { t: 'device-signed-in', device: device.id });
    changed(true);
    return device;
  }
  /** Checked before anything is stored or shown, for every route that brings a new key. */
  async function registers(ask: ClientAsk) {
    const expected = { origin, now: clock(), skew: CLOCK_SKEW_MS };
    const checked = await verifyRegistration(ask, expected);
    if (!checked.ok) refuse(checked.error);
  }
  function revoke(id: string) {
    const device = devices.get(id);
    if (!device) throw new Error('Unknown device');
    device.revoked = true;
    changed(true);
  }
  const personOf = (caller: Caller | null) => (caller ? caller.person : refuse('signed_out'));
  function deviceOf(caller: Caller | null): Device {
    const device = caller?.device ? devices.get(caller.device) : undefined;
    return device && !device.revoked ? device : refuse('no_access');
  }
  function engineOf(caller: Caller | null): Device {
    const device = deviceOf(caller);
    return device.kind === 'engine' ? device : refuse('no_access');
  }
  async function prove(proof: string, use: 'admission' | 'certificate', id?: string) {
    const claimed = (() => {
      try {
        return challengeProof.parse(decodeJwt(proof));
      } catch {
        return refuse('invalid');
      }
    })();
    if (id && id !== claimed.device) return refuse('invalid');
    const device = devices.get(claimed.device);
    if (!device || device.revoked) return refuse('no_access');
    const known = challenges.get(claimed.challenge);
    if (!known || known.expiresAt <= clock()) return refuse('expired');
    if (known.device !== device.id) return refuse('invalid');
    const checked = await verifyChallengeProof(proof, device.sign, {
      challenge: claimed.challenge,
      nonce: known.nonce,
      device: device.id,
      origin,
      use,
    });
    if (!checked.ok) return refuse('invalid');
    if (device.revoked) return refuse('no_access');
    if (known.expiresAt <= clock() || !challenges.delete(claimed.challenge))
      return refuse('expired');
    return device;
  }
  function joinFor(code: string) {
    const entry = joins.get(code);
    if (!entry) return refuse('not_found');
    if (entry.expiresAt <= clock()) return refuse('expired');
    return entry.state.state === 'waiting' ? entry : refuse('conflict');
  }
  function desktopFor(id: string) {
    const entry = desktops.get(id);
    if (!entry) return refuse('not_found');
    return entry.tries >= 5 || entry.expiresAt <= clock() ? refuse('expired') : entry;
  }

  /** See apps/cloud/directory/machine-facts.ts. */
  const remoteAccess = (engine: Device) => engine.beat?.machine.remoteAccess ?? true;
  function factsFor(engine: Device) {
    const now = clock();
    const sample = loads.get(engine.id);
    const mark = loadAsks.get(engine.id);
    const wanted = mark !== undefined && now - mark.asked < LOAD_WANTED_MS;
    const stale = !sample || now - sample.at > LOAD_ASK_AGAIN_MS;
    let told = mark?.told ?? null;
    if ((!wanted || stale) && (told === null || now - told >= LOAD_ASK_AGAIN_MS)) {
      told = now;
      notify(engine.id, { t: 'load-wanted' });
    }
    loadAsks.set(engine.id, { asked: now, told });
    const served =
      sample && now - sample.at <= LOAD_SERVED_MS && isOnline(engine) && remoteAccess(engine);
    return {
      id: engine.id,
      added: engine.added,
      icon: engine.icon,
      capacity: engine.capacity,
      load: served ? sample.load : null,
    };
  }

  const handlers: Handlers = {
    'GET health': () => ({ ok: true }),
    'GET keys': () => cloudKeys,
    'POST auth/sign-out': ({ caller, session }) => {
      if (session) browsers.delete(session);
      if (caller?.device) revoke(caller.device);
      return {};
    },
    'POST join': async ({ body, address }) => {
      await registers(body);
      const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const text = [...randomBytes(8)].map((byte) => letters[byte % letters.length]).join('');
      const code = `${text.slice(0, 4)}-${text.slice(4)}`;
      const startedAt = clock();
      const expiresAt = startedAt + JOIN_LIFETIME_MS;
      const entry = { secret: secret(), ask: body, address, startedAt, expiresAt };
      joins.set(code, { ...entry, state: { state: 'waiting' } });
      return {
        code,
        secret: entry.secret,
        verifyUrl: `${origin}/join/${code}`,
        expiresAt: entry.expiresAt,
        pollMs: 1000,
      };
    },
    'POST join/poll': ({ body }) => {
      const entry = [...joins.values()].find((candidate) => candidate.secret === body.secret);
      if (!entry) return refuse('not_found');
      return entry.state.state === 'waiting' && entry.expiresAt <= clock()
        ? { state: 'expired' }
        : entry.state;
    },
    'GET join/:code': ({ params, address }) => {
      const { ask, startedAt, expiresAt, address: from } = joinFor(params.code);
      const { name, system } = ask;
      return {
        name,
        system,
        startedAt,
        expiresAt,
        from: { address: from, same: from === address },
      };
    },
    'POST join/:code/options': ({ params }) => {
      joinFor(params.code);
      return null;
    },
    'POST join/:code/connect': async ({ caller, params }) => {
      const person = personOf(caller);
      const entry = joinFor(params.code);
      const theirs = [...devices.values()].find(
        (d) => d.sign.x === entry.ask.sign.x && !d.revoked && d.person !== person,
      );
      if (theirs) {
        entry.state = { state: 'owned', owner: people.get(theirs.person)?.name ?? 'Somebody' };
        return refuse('no_access');
      }
      const engine = enroll(person, 'engine', entry.ask);
      entry.state = { state: 'connected', certificate: await renewCertificate(engine) };
      return { machine: engine.id };
    },
    'POST join/:code/refuse': ({ params }) => {
      joinFor(params.code).state = { state: 'refused' };
      return {};
    },
    'POST desktop/start': async ({ body }) => {
      await registers(body.client);
      if (body.engine) await registers(body.engine);
      if (!body.engine && !body.client.system) return refuse('invalid');
      const id = randomUUID();
      const expiresAt = clock() + JOIN_LIFETIME_MS;
      const { client, engine, codeChallenge } = body;
      desktops.set(id, {
        challenge: codeChallenge,
        client,
        engine,
        expiresAt,
        tries: 0,
        approved: null,
      });
      return { id, url: `${origin}/desktop/${id}`, expiresAt };
    },
    'GET desktop/:id': ({ params }) => {
      const { client, engine, expiresAt } = desktopFor(params.id);
      const system = client.system ?? engine?.system ?? refuse('invalid');
      return { name: client.name, system, expiresAt, addsMachine: engine !== null };
    },
    'POST desktop/:id/options': ({ params }) => {
      desktopFor(params.id);
      return null;
    },
    'POST desktop/:id/approve': ({ caller, params }) => {
      const entry = desktopFor(params.id);
      if (entry.approved) return refuse('conflict');
      const code = secret();
      entry.approved = { code, person: personOf(caller) };
      return { code, open: `conduit://sign-in?id=${params.id}&code=${code}` };
    },
    'POST desktop/finish': async ({ body }) => {
      const entry = desktopFor(body.id);
      const hash = createHash('sha256').update(body.verifier).digest('base64url');
      if (!entry.approved || entry.approved.code !== body.code || hash !== entry.challenge) {
        entry.tries++;
        return refuse('no_access');
      }
      if (!entry.finished) {
        const { person } = entry.approved;
        const client = enroll(person, 'client', entry.client);
        const engine = entry.engine && enroll(person, 'engine', entry.engine);
        const devices = engine ? [client, engine] : [client];
        entry.finished = {
          devices,
          reply: Promise.all(devices.map(renewCertificate)).then(([client, engine]) => ({
            client,
            engine: engine ?? null,
          })),
        };
      }
      if (entry.finished.devices.some((device) => device.revoked)) return refuse('expired');
      return entry.finished.reply;
    },
    'POST devices': async ({ caller, session, body }) => {
      await registers(body);
      const device = enroll(personOf(caller), 'client', body);
      const browser = session && browsers.get(session);
      if (browser) browser.device = device.id;
      return { certificate: await renewCertificate(device) };
    },
    'POST engine-removals': async ({ body }) => {
      const device = devices.get(body.device);
      if (
        device?.kind !== 'engine' ||
        !(await verifyEngineRemoval(origin, body.device, body.proof, device.sign))
      )
        return refuse('no_access');
      if (!device.revoked) revoke(device.id);
      return {};
    },
    'DELETE engine': ({ caller }) => {
      revoke(engineOf(caller).id);
      return {};
    },
    'DELETE devices/:id': ({ caller, params }) => {
      const device = devices.get(params.id);
      if (!device || device.person !== personOf(caller)) return refuse('not_found');
      revoke(device.id);
      return {};
    },
    'POST challenges': ({ body }) => {
      const id = randomUUID();
      const nonce = secret();
      const expiresAt = clock() + CHALLENGE_LIFETIME_MS;
      const device = devices.get(body.device);
      if (!device || device.revoked) return refuse('no_access');
      challenges.set(id, { device: body.device, nonce, expiresAt });
      return { id, nonce, expiresAt };
    },
    'POST devices/:id/certificate': async ({ params, body }) => {
      const device = await prove(body.proof, 'certificate', params.id);
      return { certificate: await renewCertificate(device) };
    },
    'POST admissions': async ({ body }) => {
      const device = await prove(body.proof, 'admission');
      const token = secret();
      const expiresAt = clock() + ADMISSION_LIFETIME_MS;
      tokens.set(token, { device: device.id, expiresAt });
      return { token, device: device.id, person: device.person, expiresAt };
    },
    'GET peers/:id': async ({ caller, params }) => {
      const from = caller?.device ? devices.get(caller.device) : undefined;
      const to = devices.get(params.id);
      if (!from || !to || !hasPath(from, to)) return refuse('no_access');
      const connections = active(to.id).map(({ epoch, proof }) => ({ epoch, proof }));
      return {
        certificate: lastCertificate(to),
        epoch: connections[0]?.epoch ?? null,
        connections,
        revoked: to.revoked,
      };
    },
    'GET invites/:token': ({ params }) => {
      const { owner, expiresAt, declined } = invitation(params.token);
      if (declined) return refuse('expired');
      return {
        network: `${owner.name}’s network`,
        by: { name: owner.name },
        role: 'Member',
        shares: [],
        expiresAt,
      };
    },
    'POST invites/:token/answer': ({ caller, params, body }) => {
      const invite = invitation(params.token);
      const { owner } = invite;
      if (invite.declined)
        return !body.accept && invite.declined === personOf(caller)
          ? { network: null, waiting: false }
          : refuse('expired');
      if (invite.joined && (!body.accept || invite.joined !== personOf(caller)))
        return refuse('expired');
      const person = personOf(caller);
      if (owner.id === person) return refuse('no_access');
      if (invite.joined) return { network: owner.network, waiting: false };
      if (body.accept) invite.joined = person;
      else invite.declined = person;
      if (!body.accept) return { network: null, waiting: false };
      members.get(owner.network)?.add(person);
      changed(true);
      return { network: owner.network, waiting: false };
    },
    'POST networks/:id/machines': ({ caller, params, body }) => {
      const person = personOf(caller);
      if (!roleOf(params.id, person)?.permissions.includes('machines.bring'))
        return refuse('no_access');
      for (const id of body.machines) {
        const machine = devices.get(id);
        if (machine?.kind !== 'engine' || machine.person !== person || machine.revoked)
          return refuse('no_access');
      }
      withdrawBrought(params.id, person);
      const listed = brought.get(params.id) ?? new Set<string>();
      for (const id of body.machines) listed.add(id);
      brought.set(params.id, listed);
      changed(false);
      return {};
    },
    'PATCH networks/:id/people/:person': ({ caller, params, body }) => {
      const owner = people.get(personOf(caller));
      if (
        owner?.network !== params.id ||
        owner.id === params.person ||
        !members.get(params.id)?.has(params.person)
      )
        return refuse('no_access');
      const role = roles.get(params.id)?.find((r) => r.id === body.role);
      if (!role) return refuse('not_found');
      if (body.revision !== undefined && role.revision !== body.revision) return refuse('conflict');
      if (role.name === 'Owner') return refuse('no_access');
      assigned.set(`${params.id}:${params.person}`, role.id);
      if (!role.permissions.includes('machines.bring')) withdrawBrought(params.id, params.person);
      changed(true);
      return {};
    },
    'GET networks/:id/roles': ({ caller, params }) => {
      if (!members.get(params.id)?.has(personOf(caller))) return refuse('no_access');
      return roles.get(params.id) ?? [];
    },
    'DELETE networks/:id/people/:person': ({ caller, params }) => {
      const owner = people.get(personOf(caller));
      if (owner?.network !== params.id || owner.id === params.person) return refuse('no_access');
      if (
        !members.get(params.id)?.delete(params.person) &&
        !suspendedMembers.get(params.id)?.delete(params.person)
      )
        return refuse('not_found');
      withdrawBrought(params.id, params.person);
      grants = grants.filter((grant) => grant.network !== params.id || grant.to !== params.person);
      for (const [id, space] of spaces) {
        if (space.network !== params.id) continue;
        if (space.owner === params.person) spaces.delete(id);
        else if (space.people.includes(params.person))
          spaces.set(id, {
            ...space,
            people: space.people.filter((person) => person !== params.person),
          });
      }
      changed(true);
      return {};
    },
    'GET directory': ({ caller }) => directoryFor(personOf(caller)),
    'GET machines': ({ caller }) => {
      const person = personOf(caller);
      const may = (d: Device) => {
        if (caller?.kind !== 'engine') return machineAccess(person, d) !== null;
        if (d.id === caller.device) return false;
        return (
          d.person === person ||
          grants.some(
            (g) => g.to === person && g.agentsToo && g.on.kind === 'machine' && g.on.id === d.id,
          )
        );
      };
      return {
        machines: [...devices.values()]
          .filter((d) => d.kind === 'engine' && !d.revoked && may(d))
          .map(factsFor),
      };
    },
    'PUT machines/:id/icon': ({ caller, params, body }) => {
      const machine = devices.get(params.id);
      if (machine?.kind !== 'engine' || machine.revoked || machine.person !== personOf(caller))
        return refuse('no_access');
      machine.icon = body.icon;
      return {};
    },
    'PUT engine-capacity': ({ caller, body }) => {
      engineOf(caller).capacity = body;
      return {};
    },
    'POST engine-load': ({ caller, body }) => {
      const engine = engineOf(caller);
      if (!remoteAccess(engine)) {
        loads.delete(engine.id);
        return { wanted: false };
      }
      loads.set(engine.id, { load: body, at: clock() });
      const mark = loadAsks.get(engine.id);
      return { wanted: mark !== undefined && clock() - mark.asked < LOAD_WANTED_MS };
    },
    'GET preferences': ({ caller }) => preferencesOf(personOf(caller)),
    'PATCH preferences': ({ caller, body }) => {
      const person = personOf(caller);
      const next = { ...preferencesOf(person), ...body };
      preferences.set(person, next);
      return next;
    },
    'GET account': ({ caller }) => {
      const me = people.get(personOf(caller)) ?? refuse('not_found');
      return {
        id: me.id,
        name: me.name,
        email: me.email,
        providers: ['github'],
        passkeys: [],
        devices: devicesOf(me.id).map(({ id, kind, name, system, lastSeen }) => ({
          id,
          kind,
          name,
          system,
          lastSeen,
          current: id === caller?.device,
        })),
        owned: [
          {
            id: me.network,
            name: `${me.name}’s network`,
            members: members.get(me.network)?.size ?? 1,
          },
        ],
      };
    },
    'GET access-requests': ({ caller }) => {
      const me = personOf(caller);
      return [...accessRequests.values()]
        .filter((row) => row.owner === me || row.request.from === me)
        .map((row) => row.request);
    },
    'POST access-requests': ({ caller, body }) => {
      const from = personOf(caller);
      const { on, level } = body;
      const owner =
        on.kind === 'space'
          ? spaces.get(on.id)?.owner
          : devices.get(on.kind === 'session' ? on.machine : on.id)?.person;
      if (!owner || owner === from) return refuse('no_access');
      const network = requestNetwork(from, owner, level);
      if (!network) return refuse('no_access');
      if (
        [...accessRequests.values()].some(
          (row) =>
            row.request.from === from && JSON.stringify(row.request.on) === JSON.stringify(on),
        )
      )
        return refuse('conflict');
      const request = { id: randomUUID(), from, on, at: clock(), ...(level ? { level } : {}) };
      accessRequests.set(request.id, { owner, network, request });
      notifyRequestCount(owner);
      notifyRequestCount(from);
      return request;
    },
    'DELETE access-requests/:id': ({ caller, params }) => {
      const row = accessRequests.get(params.id);
      if (row?.request.from !== personOf(caller)) return refuse('no_access');
      accessRequests.delete(params.id);
      notifyRequestCount(row.owner);
      notifyRequestCount(row.request.from);
      return {};
    },
    'POST access-requests/:id/answer': ({ caller, params, body }) => {
      const by = personOf(caller);
      const row = accessRequests.get(params.id);
      if (!row || row.owner !== by) return refuse('no_access');
      const { on, from: to } = row.request;
      if (body.level) {
        const made = {
          id: randomUUID(),
          network: row.network,
          by,
          to,
          on,
          level: body.level,
          agentsToo: false,
          at: clock(),
        };
        const denied = mayGrant(made);
        if (denied || !requestNetwork(to, by, body.level)) return refuse(denied ?? 'no_access');
        grants = grants.filter(
          (g) =>
            g.to !== to || g.network !== row.network || JSON.stringify(g.on) !== JSON.stringify(on),
        );
        grants.push(made);
        changed(true);
      }
      accessRequests.delete(params.id);
      notifyRequestCount(by);
      for (const device of devicesOf(to))
        notify(device.id, { t: 'request-answered', on, allowed: !!body.level });
      return {};
    },
    'GET grants': ({ caller }) => {
      const person = personOf(caller);
      return grants.filter((g) => g.to === person || g.by === person);
    },
    'PUT grants': ({ caller, body }) => {
      const resource = JSON.stringify(body.on);
      const before = grants.find(
        (g) => g.network === body.network && g.to === body.to && JSON.stringify(g.on) === resource,
      );
      const made = { ...body, id: before?.id ?? randomUUID(), by: personOf(caller), at: clock() };
      const parsed = grant.safeParse(made);
      if (!parsed.success) return refuse('no_access');
      const allowed = mayGrant(parsed.data);
      if (allowed) return refuse(allowed);
      grants = grants.filter((g) => g !== before);
      grants.push(parsed.data);
      changed(true);
      return parsed.data;
    },
    'DELETE grants/:id': ({ caller, params }) => {
      const person = personOf(caller);
      const found = grants.find((g) => g.id === params.id && (g.by === person || g.to === person));
      if (!found) return refuse('no_access');
      grants = grants.filter((g) => g !== found);
      changed(true);
      return {};
    },
    'POST spaces': ({ caller, body }) => {
      const owner = personOf(caller);
      const id = body.id ?? randomUUID();
      if (!members.get(body.network)?.has(owner)) return refuse('no_access');
      const digest = JSON.stringify([body.network, owner, body.name]);
      const first = createdSpaces.get(id);
      if (first && first.digest !== digest) return refuse('conflict');
      if (first && !spaces.has(id)) return refuse('not_found');
      const existing = spaces.get(id);
      if (
        existing &&
        (existing.owner !== owner ||
          existing.network !== body.network ||
          (!first && existing.name !== body.name))
      )
        return refuse('conflict');
      if (first) return { id, network: body.network, name: body.name, owner, people: [owner] };
      if (existing) return spaceView(existing);
      if (
        [...spaces.values()].filter((s) => s.network === body.network && s.owner === owner)
          .length >= SPACES_MAX
      )
        return refuse('limit');
      if (body.id) createdSpaces.set(id, { digest, created: clock() });
      const created = {
        id,
        name: body.name,
        network: body.network,
        owner,
        people: [owner],
        sessions: [],
      };
      spaces.set(id, created);
      changed(true);
      return spaceView(created);
    },
    'POST spaces/adopt': ({ caller, body }) => {
      const { person } = engineOf(caller);
      if (body.was && deletedSpaces.get(body.was) === person) return { gone: true as const };
      const { network } = people.get(person) ?? refuse('not_found');
      const known = [...spaces.values()].find(
        (space) => space.network === network && space.owner === person && space.name === body.name,
      );
      if (known) return { id: known.id };
      const id = randomUUID();
      spaces.set(id, { id, network, name: body.name, owner: person, people: [], sessions: [] });
      changed(false);
      return { id };
    },
    'PATCH spaces/:id': ({ caller, params, body }) => {
      const space = spaces.get(params.id);
      if (space?.owner !== personOf(caller)) return refuse('no_access');
      space.name = body.name;
      changed(false);
      return spaceView(space);
    },
    'DELETE spaces/:id': ({ caller, params }) => {
      if (spaces.get(params.id)?.owner !== personOf(caller)) return refuse('no_access');
      spaces.delete(params.id);
      deletedSpaces.set(params.id, personOf(caller));
      changed(true);
      return {};
    },
    'PUT spaces/:id/people': ({ caller, params, body }) => {
      const owner = personOf(caller);
      const space = spaces.get(params.id);
      if (space?.owner !== owner) return refuse('no_access');
      space.people = [...new Set([owner, ...body.people])];
      changed(true);
      return spaceView(space);
    },
    'PUT spaces/:id/sessions': ({ caller, params, body }) => {
      const person = personOf(caller);
      const space = spaces.get(params.id);
      if (!space) return refuse('no_access');
      const at = { machine: body.machine, session: body.session };
      const mine = devices.get(at.machine)?.person === person;
      const inside = holding(at) === space;
      if (body.in) {
        if (!mine || !membersOf(space).has(person)) return refuse('no_access');
        withdrawn.delete(addressKey(at));
        if (inside) return {};
        if (!agreedTo(space, person, body.people)) return refuse('conflict');
        takeOut(at);
        space.sessions.push(at);
      } else {
        if (!mine && space.owner !== person) return refuse('no_access');
        if (!inside) return {};
        takeOut(at);
        withdrawn.set(addressKey(at), space.id);
      }
      changed(true);
      return {};
    },
    'POST heartbeat': async ({ caller, body }) => {
      const engine = engineOf(caller);
      const ours = body.connections.every(
        (c) =>
          c.to.machine === engine.id || (c.kind === 'messages' && c.from.machine === engine.id),
      );
      if (!ours) return refuse('invalid');
      const open = reports.get(engine.id);
      const pages = [...(open?.report === body.report ? open.pages : []), body];
      const all = pages.flatMap((page) => page.sessions);
      const links = pages.flatMap((page) => page.connections);
      if (all.length > REPORT_SESSIONS || links.length > REPORT_CONNECTIONS) return refuse('limit');
      if (new Set(all.map((s) => s.session)).size < all.length) return refuse('invalid');
      reports.set(engine.id, { report: body.report, pages, at: clock() });
      engine.lastSeen = clock();
      if (body.last) {
        // Directory presence reflects completed heartbeat reports, not unrelated authenticated requests.
        engine.beatAt = clock();
        reports.delete(engine.id);
        const before = JSON.stringify([engine.beat, [...spaces.values()]]);
        const reported = engine.beat?.sessions ?? [];
        engine.beat = {
          machine: body.machine,
          sessions: all.map((s) => ({
            ...s,
            controller: controls(s.controller, engine, s.session) ? s.controller : null,
          })),
          connections: links,
        };
        if (!body.machine.remoteAccess) loads.delete(engine.id);
        engine.name = body.machine.name;
        engine.version = body.machine.version;
        engine.form = body.machine.form;
        place(
          engine,
          reported,
          engine.beat.sessions,
          new Map(
            pages.flatMap((page) =>
              (page.agreed ?? []).flatMap((group) =>
                group.sessions.map((session) => [session, group.people] as const),
              ),
            ),
          ),
        );
        if (JSON.stringify([engine.beat, [...spaces.values()]]) !== before) changed(false);
        else settle();
      }
      return { snapshot: await snapshotOf(engine) };
    },
    'POST engine-activity': ({ caller, body }) => {
      const engine = engineOf(caller);
      if (!engine.beat?.sessions.some((s) => s.session === body.session))
        return refuse('no_access');
      activity.push({ ...body, machine: engine.id, at: clock() });
      return {};
    },
    'POST mail': ({ caller, body }) => enqueueLetter(deviceOf(caller), body),
    'POST mail/batch': ({ caller, body }) => enqueueBatch(deviceOf(caller), body),
    'GET mail': ({ caller }) => {
      const { id } = engineOf(caller);
      settle();
      return page(lettersOf(id));
    },
    'GET mail/after/:id': ({ caller, params }) => {
      const { id } = engineOf(caller);
      settle();
      const letters = lettersOf(id);
      const place = letters.findIndex((item) => item.id === params.id);
      return place < 0 ? refuse('not_found') : page(letters.slice(place + 1));
    },
    'GET mail/returned': ({ caller }) => {
      const { id } = deviceOf(caller);
      settle();
      return [...returned].flatMap(([mailId, item]) =>
        item.from === id &&
        (item.why === 'key_changed' || batchesByLetter.get(mailId)?.state !== 'waiting')
          ? [{ id: mailId, to: item.to, why: item.why }]
          : [],
      );
    },
    'POST mail/ack': ({ caller, body }) => {
      const { id } = deviceOf(caller);
      let removed = 0;
      const over = (mailId: string, why: 'delivered' | 'refused') => {
        const item = mail.get(mailId);
        if (item?.to !== id) return false;
        mail.delete(mailId);
        returned.set(mailId, { from: item.from, to: id, why });
        const batch = batchesByLetter.get(mailId);
        if (!batch) notify(item.from, { t: 'mail' });
        else if (
          why === 'refused' ||
          batch.ids.every((letter) => returned.get(letter)?.why === 'delivered')
        )
          finishBatch(batch, why);
        return true;
      };
      for (const mailId of body.ids)
        if (
          over(mailId, 'delivered') ||
          (batchesByLetter.get(mailId)?.state !== 'waiting' &&
            returned.get(mailId)?.from === id &&
            returned.delete(mailId))
        )
          removed++;
      for (const mailId of body.refused ?? []) if (over(mailId, 'refused')) removed++;
      return { removed };
    },
  };
  interface MailBatchState {
    from: string;
    to: string;
    expiresAt: number;
    ids: string[];
    state: 'waiting' | 'refused' | 'delivered' | 'expired' | 'removed';
  }
  const batches = new Map<string, MailBatchState>();
  const batchesByLetter = new Map<string, MailBatchState>();
  function finishBatch(batch: MailBatchState, state: Exclude<MailBatchState['state'], 'waiting'>) {
    if (batch.state !== 'waiting') return;
    batch.state = state;
    for (const id of batch.ids) {
      mail.delete(id);
      returned.set(id, { from: batch.from, to: batch.to, why: state });
    }
    notify(batch.from, { t: 'mail' });
  }

  const reports = new Map<string, { report: string; pages: HeartbeatBody[]; at: number }>();
  const preferencesOf = (person: string): Preferences =>
    preferences.get(person) ?? { lastView: 'dashboard', showHiddenFolders: false, spaces: {} };
  /** Why this grant can't be made, or null. Only the owner of a thing gives it, and only to a fellow member. */
  function mayGrant(made: Grant): NetworkErrorCode | null {
    const { on } = made;
    const owner =
      on.kind === 'space'
        ? spaces.get(on.id)?.owner
        : devices.get(on.kind === 'machine' ? on.id : on.machine)?.person;
    const inside = members.get(made.network);
    if (!owner || !inside) return 'no_access';
    if (on.kind === 'space' && spaces.get(on.id)?.network !== made.network) return 'no_access';
    return owner === made.by && inside.has(made.by) && inside.has(made.to) && made.to !== made.by
      ? null
      : 'no_access';
  }

  function enqueueLetter(
    from: Device,
    body: SealedMail,
    tell = (device: string) => notify(device, { t: 'mail' }),
  ) {
    const related = batchesByLetter.get(body.id);
    if (related) {
      if (related.from !== from.id || related.to !== body.to) return refuse('conflict');
      if (related.state !== 'waiting') {
        tell(from.id);
        return {};
      }
    }
    const to = devices.get(body.to);
    if (!canRoute(from, to) || to.kind !== 'engine') return refuse('no_access');
    const waiting = mail.get(body.id);
    const known = waiting ?? returned.get(body.id);
    if (known && (known.from !== from.id || known.to !== body.to)) return refuse('conflict');
    if (related && waiting) {
      tell(body.to);
      return {};
    }
    const { expiresAt } = body;
    if (expiresAt <= clock() || expiresAt > clock() + MAIL_LIFETIME_MS + CLOCK_SKEW_MS)
      return refuse('expired');
    if (!SEALED.test(body.sealed)) return refuse('invalid');
    const over = returned.get(body.id)?.why;
    if (over === 'delivered' || over === 'refused') {
      tell(from.id);
      return {};
    }
    if ((to.serials.get(body.keySerial) ?? 0) <= clock()) return refuse('stale');
    const letters = lettersOf(to.id).filter((item) => item.id !== body.id);
    const outcomes = [...returned.values()].filter(
      ({ to: at, why }) =>
        at === to.id && (why === 'delivered' || why === 'refused' || why === 'key_changed'),
    );
    const held = letters.reduce((sum, item) => sum + item.sealed.length, 0);
    const all = [...letters, ...outcomes];
    if (
      held + body.sealed.length > MAILBOX_BYTES ||
      all.length >= MAILBOX_LETTERS.all ||
      all.filter((item) => item.from === from.id).length >= MAILBOX_LETTERS.sender ||
      (from.kind === 'client' &&
        all.filter((item) => {
          const sender = devices.get(item.from);
          return sender?.kind === 'client' && sender.person === from.person;
        }).length >= MAILBOX_LETTERS.sender)
    )
      return refuse('mailbox_full');
    mail.set(body.id, { ...body, from: from.id });
    returned.delete(body.id);
    tell(to.id);
    return {};
  }

  function enqueueBatch(from: Device, body: MailBatch) {
    const { batch, envelopes } = body;
    const { to, expiresAt } = envelopes[0];
    const target = devices.get(to);
    if (!canRoute(from, target) || target.kind !== 'engine') return refuse('no_access');
    const ids = envelopes.map((item) => item.id).toSorted();
    const before = batches.get(batch);
    if (before) {
      if (
        before.from !== from.id ||
        before.to !== to ||
        before.expiresAt !== expiresAt ||
        JSON.stringify(before.ids) !== JSON.stringify(ids)
      )
        return refuse('conflict');
      notify(before.state === 'waiting' ? to : from.id, { t: 'mail' });
      return {};
    }
    if (ids.some((id) => batchesByLetter.has(id) || mail.has(id) || returned.has(id)))
      return refuse('conflict');
    const previousMail = new Map(mail);
    const previousReturns = new Map(returned);
    const tell = new Set<string>();
    try {
      for (const item of envelopes) enqueueLetter(from, item, (device) => tell.add(device));
    } catch (error) {
      mail.clear();
      returned.clear();
      for (const [id, item] of previousMail) mail.set(id, item);
      for (const [id, item] of previousReturns) returned.set(id, item);
      throw error;
    }
    const made: MailBatchState = { from: from.id, to, ids, expiresAt, state: 'waiting' };
    batches.set(batch, made);
    for (const id of ids) batchesByLetter.set(id, made);
    for (const device of tell) notify(device, { t: 'mail' });
    return {};
  }

  // HTTP

  function identify(req: IncomingMessage): { caller: Caller | null; session: string | null } {
    const [, token] = /^Bearer ([\w-]+)$/.exec(req.headers.authorization ?? '') ?? [];
    if (req.headers.authorization !== undefined) {
      const device = token ? authenticate(token) : undefined;
      if (!device) return refuse('signed_out');
      device.lastSeen = Math.max(device.lastSeen, clock());
      const { kind, person, id } = device;
      return { caller: { kind, person, device: id }, session: null };
    }
    const [, session] = /(?:^|; )conduit-test=([\w-]+)/.exec(req.headers.cookie ?? '') ?? [];
    const browser = session ? browsers.get(session) : undefined;
    if (!browser) return { caller: null, session: null };
    if (req.method !== 'GET' && req.headers.origin !== origin) return refuse('no_access');
    return { caller: { kind: 'client', ...browser }, session };
  }
  const incomingBatches = new Map<string, number>();
  async function answer(req: IncomingMessage): Promise<NetworkResult<unknown>> {
    const { pathname, searchParams } = new URL(req.url ?? '/', origin);
    // A new network has no published Library version. Only its initial reads
    // are simulated here. Publishing and approvals use the real Cloud in tests.
    const library =
      /^\/v2\/library\/([^/]+)\/(current|history|collections|applied|changes|friction)$/.exec(
        pathname,
      );
    if (req.method === 'GET' && library) {
      const { caller } = identify(req);
      const person = personOf(caller);
      const network = library[1];
      if (!z.uuid().safeParse(network).success) return refuse('invalid');
      if (!members.get(network)?.has(person)) return refuse('no_access');
      const key = `GET ${library[2]}` as
        | 'GET current'
        | 'GET history'
        | 'GET collections'
        | 'GET applied'
        | 'GET changes'
        | 'GET friction';
      requests.push(key);
      const route = libraryRoutes[key];
      const query = ('query' in route ? route.query : z.strictObject({})).safeParse(
        Object.fromEntries(searchParams),
      );
      if (!query.success) return refuse('invalid');
      if (key === 'GET friction' && caller?.kind === 'engine' && !searchParams.has('session'))
        return refuse('no_access');
      const value =
        key === 'GET current' ? null : key === 'GET friction' ? { entries: [], more: false } : [];
      return { ok: true, value: route.result.parse(value) };
    }
    const path = pathname.replace(/^\/v2\//, '');
    const found = patterns.find(({ method, match }) => method === req.method && match.test(path));
    if (!found || path === pathname) return refuse('not_found');
    const { route, names, match } = found;
    requests.push(route);
    const failure = failures.get(route);
    if (failure) return refuse(failure);
    const { by, body: schema, result } = cloudRoutes[route];
    const { caller, session } = by === 'anyone' ? { caller: null, session: null } : identify(req);
    if (by !== 'anyone' && !caller) return refuse('signed_out');
    if ((by === 'client' || by === 'engine') && caller?.kind !== by) return refuse('no_access');
    const batchDevice = route === 'POST mail/batch' ? caller?.device : null;
    const batchPerson = batchDevice && caller?.kind === 'client' ? `person:${caller.person}` : null;
    if (route === 'POST mail/batch' && !batchDevice) return refuse('no_access');
    if (batchDevice) {
      if (Number(req.headers['content-length'] ?? 0) > MAIL_BATCH_BYTES) return refuse('limit');
      const keys = batchPerson ? [batchDevice, batchPerson] : [batchDevice];
      if (keys.some((key) => (incomingBatches.get(key) ?? 0) >= MAIL_BATCH_CONCURRENT))
        return refuse('limit');
      for (const key of keys) incomingBatches.set(key, (incomingBatches.get(key) ?? 0) + 1);
    }
    try {
      const limit = batchDevice ? MAIL_BATCH_BYTES : BODY_CHARS;
      let bytes = 0;
      let text = '';
      const decoder = new TextDecoder('utf-8', { fatal: true });
      for await (const chunk of req) {
        text += decoder.decode(chunk, { stream: true });
        bytes += Buffer.byteLength(chunk);
        if (bytes > limit) return refuse('limit');
      }
      const body = schema.safeParse(text ? parseStrictJson(text, limit) : {});
      if (!body.success) return refuse('invalid');
      const handler = handlers[route] as ((request: Request<CloudRoute>) => unknown) | undefined;
      if (!handler) return refuse('not_found');
      const values = match.exec(path)?.slice(1).map(decodeURIComponent) ?? [];
      const params = Object.fromEntries(names.map((name, i) => [name, values[i]]));
      const value = await handler({
        caller,
        session,
        address: req.socket.remoteAddress ?? '',
        params,
        body: body.data,
      });
      return { ok: true, value: result.parse(value) };
    } finally {
      for (const key of [batchDevice, batchPerson]) {
        if (!key) continue;
        const count = incomingBatches.get(key) ?? 0;
        if (count > 1) incomingBatches.set(key, count - 1);
        else incomingBatches.delete(key);
      }
    }
  }
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (!available) return req.socket.destroy();
    const complete = work?.start(`HTTP ${req.method} ${req.url}`);
    if (complete) {
      res.once('finish', complete);
      res.once('close', complete);
    }
    let outcome: NetworkResult<unknown>;
    try {
      outcome = await answer(req);
      await options.beforeReply?.(req);
    } catch (error) {
      outcome = { ok: false, error: error instanceof Refusal ? error.code : 'invalid' };
      if (!(error instanceof Refusal || error instanceof SyntaxError)) faults.push(error);
    }
    if (res.destroyed) return;
    res.writeHead(httpStatus(outcome), {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      // Undici schedules pooled connection reuse through the timers under test.
      ...(work ? { connection: 'close' } : {}),
    });
    res.end(JSON.stringify(outcome));
  });
  /** Mistakes in this stand-in itself. `close` throws them, so a test can't pass over one. */
  const faults: unknown[] = [];
  await broker.listen();
  const relay = new WebSocketServer({
    server,
    path: '/v2/relay',
    maxPayload: 1024 * 1024,
    perMessageDeflate: false,
    verifyClient: ({ origin: from }: { origin?: string }) =>
      available && (!from || from === origin || (options.clientOrigins ?? []).includes(from)),
  });
  relay.on('connection', (socket, req) => {
    broker.handle(createWebSocketStream(socket), req);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  if (options.observeWork) {
    work = observePeerWork(origin, (id) => relayDelayMs > 0 || stalled?.device === relayDevice(id));
  }
  const ticking = setInterval(settle, 1000);
  ticking.unref();

  const find = (id: string) => {
    const device = devices.get(id);
    if (!device) throw new Error('Unknown device');
    return device;
  };
  return {
    origin,
    cloudKeys,
    clock,
    waitForWork: () => work?.wait(),
    /** Routes called so far, such as `GET peers/:id`. */
    requests,
    /** Frames the relay has accepted so far, how many of them a delay still holds, and how many it refused. */
    relayed,
    delayRelay(ms: number) {
      relayDelayMs = ms;
    },
    observeRelay(delivered: typeof observeRelay) {
      observeRelay = delivered;
    },
    /** Interrupt the HTTP and relay connections without losing devices or the directory. */
    setAvailable(next: boolean) {
      available = next;
      if (next) return;
      server.closeAllConnections();
      for (const socket of relay.clients) socket.terminate();
    },
    activity,
    notify,
    person(name: string): TestPerson {
      const email = `${name.toLowerCase().replace(/\W+/g, '.')}@example.test`;
      const made = { id: randomUUID(), name, email, network: randomUUID() };
      people.set(made.id, made);
      const builtins = [
        ['Owner', 9],
        ['Admin', 8],
        ['Member', 3],
        ['Guest', 0],
      ] as const;
      roles.set(
        made.network,
        builtins.map(([name, count]) => ({
          id: randomUUID(),
          name,
          builtIn: true,
          permissions: permission.options.slice(0, count),
          maxLevel: 'control-start',
          revision: 1,
        })),
      );
      members.set(made.network, new Set([made.id]));
      return made;
    },
    /** A single-use Member link with no shares. */
    invite(owner: TestPerson) {
      const token = randomUUID();
      invitations.set(token, { owner, expiresAt: clock() + 86400000 });
      return token;
    },
    /** Joins a person to another's network, which a grant needs. */
    addMember(network: string, person: string) {
      const inside = members.get(network);
      if (!inside || !people.has(person)) throw new Error('Unknown network or person');
      inside.add(person);
      suspendedMembers.get(network)?.delete(person);
      changed(true);
    },
    suspendMember(network: string, person: string) {
      if (!members.get(network)?.delete(person)) throw new Error('Unknown member');
      withdrawBrought(network, person);
      const paused = suspendedMembers.get(network) ?? new Set();
      paused.add(person);
      suspendedMembers.set(network, paused);
      grants = grants.filter((grant) => grant.network !== network || grant.to !== person);
      changed(true);
    },
    signMemberships(include: boolean) {
      signMemberships = include;
      changed(true);
    },
    async device(person: string, kind: DeviceKind, name: string = kind): Promise<TestDevice> {
      if (!people.has(person)) throw new Error('Unknown person');
      const [sign, encrypt] = await Promise.all([generate('ECDSA'), generate('ECDH')]);
      const ask = { name, system: 'linux' as const, version: '1.0.0' };
      const made = enroll(person, kind, { ...ask, sign: sign.jwk, encrypt: encrypt.jwk });
      await renewCertificate(made);
      const { id } = made;
      const keys = { id, signKey: sign.key, decryptKey: encrypt.key };
      return { id, person, kind, name, keys, sign: sign.jwk, encrypt: encrypt.jwk };
    },
    pendingMail: (machine: string) => lettersOf(machine).length,
    /** The last one issued, as `GET peers/:id` gives it. It ends unless something renews it. */
    certificate: async (device: string) => lastCertificate(find(device)),
    /** A new one, as from `POST devices/:id/certificate`. */
    renewCertificate: (device: string) => renewCertificate(find(device)),
    /** One the real Cloud never signs, for testing that a reader refuses it. */
    forgeCertificate: (device: string, over: Partial<DeviceCertificate>) =>
      signCertificate(find(device), over),
    snapshot: (engine: string) => snapshotOf(find(engine)),
    /** A signed-in browser: send the value as the `cookie` header. */
    signIn(person: string): string {
      if (!people.has(person)) throw new Error('Unknown person');
      const session = secret();
      browsers.set(session, { person, device: null });
      return `conduit-test=${session}`;
    },
    /** A real peer for one of this Cloud's devices. `close` also closes it. */
    connect(device: TestDevice, more: Partial<NetworkPeerOptions> = {}): NetworkPeer {
      const peer = connectNetworkPeer({
        origin,
        keys: device.keys,
        certificate: async () => lastCertificate(find(device.id)),
        cloudKeys: async () => cloudKeys,
        ...more,
      });
      peers.add(peer);
      return peer;
    },
    /** Replaces every grant. Throws where the real Cloud would refuse to make one. */
    setGrants(next: (Omit<Grant, 'id' | 'at'> & Partial<Pick<Grant, 'id' | 'at'>>)[]) {
      const made = next.map((g) => grant.parse({ id: randomUUID(), at: clock(), ...g }));
      for (const one of made) {
        const why = mayGrant(one);
        if (why) throw new Error(`The Cloud refuses this grant: ${why}`);
      }
      grants = made;
      changed(true);
    },
    setSpaces(next: TestSpace[]) {
      for (const space of next)
        for (const { machine } of space.sessions)
          if (![space.owner, ...space.people].includes(find(machine).person))
            throw new Error('A space can hold only sessions of its members');
      spaces.clear();
      for (const space of next) spaces.set(space.id, space);
      changed(true);
    },
    revoke,
    /** Cuts the device's connection and refuses new ones until `goOnline`. */
    goOffline(device: string) {
      find(device).unplugged = true;
      for (const id of sockets.keys())
        if (relayDevice(id) === device) hangUp(id, 'machine_offline');
    },
    goOnline(device: string) {
      find(device).unplugged = false;
    },
    /** The relay stops acknowledging and delivering what a device sends, but keeps its socket. `next` lets one through. */
    stallRelay(device: string) {
      const held: (() => void)[] = [];
      stalled = { device, held };
      return {
        waiting: () => held.length,
        next: () => held.shift()?.(),
        end() {
          stalled = null;
          for (const answer of held.splice(0)) answer();
        },
      };
    },
    /** The relay acknowledges the next frames and delivers none of them. */
    loseFrames(count: number) {
      losing = count;
    },
    /** Sends a device a refusal, whether or not anything was refused. */
    refuseTo: turnBack,
    /** Models a heartbeat timeout for one machine while keeping the other leases current. */
    expirePresence(device: string) {
      const engine = find(device);
      if (engine.kind !== 'engine') throw new Error('Only an engine reports presence');
      if (engine.beatAt !== null)
        engine.beatAt = Math.min(engine.beatAt, clock() - OFFLINE_AFTER_MS);
      settle();
    },
    /** As after a sleep longer than an admission: its token counts no more, while its socket may still be open. */
    endAdmissions(device: string) {
      for (const [token, entry] of tokens) if (entry.device === device) tokens.delete(token);
    },
    /** Until it is called with null, this machine refuses the device, whose own directory still lists it. */
    unknownTo(machine: string, device: string | null) {
      if (device) unknown.set(machine, device);
      else unknown.delete(machine);
      // No other machine is told: an app fetches its directory again when its own Engine hears of a change.
      notify(machine, { t: 'access', revision: ++revision });
    },
    /** Moves the Cloud's clock only. Devices keep their own. */
    advance(ms: number) {
      offset += ms;
      settle();
    },
    /** Makes one route fail until it is called again with null. */
    fail(route: CloudRoute, error: NetworkErrorCode | null) {
      if (error) failures.set(route, error);
      else failures.delete(route);
    },
    async close() {
      work?.close();
      clearInterval(ticking);
      await Promise.all([...peers].map((peer) => peer.close()));
      for (const socket of relay.clients) socket.terminate();
      await new Promise<void>((resolve) => relay.close(() => resolve()));
      await new Promise<void>((resolve) => broker.close(() => resolve()));
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (faults.length) throw new AggregateError(faults, 'The test Cloud broke its own contract');
    },
  };
}
