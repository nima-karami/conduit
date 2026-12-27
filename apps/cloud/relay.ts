import type { IncomingMessage, Server } from 'node:http';
import { isIP } from 'node:net';
import { type NetworkEvent, networkEvent } from '@conduit/protocol/network/directory';
import {
  admissionRenewal,
  CLIENT_CONNECTIONS,
  relayFrame as frameSchema,
  relayDevice,
  relayLogin,
  relayRefusal,
  relayTopics,
} from '@conduit/protocol/network/relay';
import { parseStrictJson } from '@conduit/protocol/strict-json';
import { Aedes, type Client } from 'aedes';
import memory from 'aedes-persistence';
import { type WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { reportFault } from './fault';
import { hash, networkPrefix } from './identity/sessions';
import type { CloudContext } from './module';
import { createRelayOutput } from './relay-output';
import { createShares, type Hold } from './shares';

// What other people together may have queued at one Engine: above the 8 MiB window a sender keeps
// unopened on one link, and leaving the Engine's owner room in the 16 MiB a socket may queue.
const OTHERS_QUEUE_BYTES = 12 * 1024 * 1024;
// A closed sender's bytes stay queued, so a smaller one may go past the bound, but only this far.
const OTHERS_QUEUE_CEILING = 14 * 1024 * 1024;

export function createPacer() {
  const rate = 8 * 1024 * 1024;
  let debt = 0,
    last = 0;
  return (size: number, now: number, pending = 0) => {
    // A peer waits at eight in flight. Allow room for admission renewal too.
    if (pending >= 16) return null;
    debt = Math.max(0, debt - (Math.max(0, now - last) * rate) / 1000) + size;
    last = now;
    if (debt <= rate) return 0;
    return Math.ceil(((debt - rate) * 1000) / rate);
  };
}
export function createPendingSockets() {
  const take = createShares(30, 500);
  return { reserve: (key: string) => take(key)?.release ?? null };
}
type Live = {
  proof: string;
  client: Client;
  token: string;
  epoch: string;
  peers: Map<string, string>;
  person: string;
  kind: string;
  /** Its place in its person's share of the live connections. */
  place: Hold;
  /** What each other person has put in this socket's queue and it has not yet taken. */
  queued: Map<string, { bytes: number; from: Set<Client> }>;
  charge: ReturnType<typeof createPacer>;
  paced: number;
  /** Settles when the last held publish has gone on. */
  forwarded: Promise<unknown>;
};
export async function createNetworkRelay(
  server: Server,
  ctx: CloudContext,
  origin: string,
  canRoute: (from: string, to: string) => boolean,
) {
  const live = new Map<string, Live>();
  const addresses = new Map<string, Set<string>>();
  function sessions(device: string) {
    return [...(addresses.get(device) ?? [])].flatMap((id) => current(id) ?? []);
  }
  function target(device: string, epoch: string) {
    return sessions(device).find((session) => session.epoch === epoch);
  }
  const { inbox, notices, admission } = relayTopics;
  let refusals = 0;
  const anonymous = createPendingSockets();
  // A person with ten devices at ten connections each, a tenth of all of them.
  const connected = createShares(100, 1000);
  const sent = new WeakMap<Buffer, () => void>();
  const release = new WeakMap<IncomingMessage, () => void>();
  const valid = ctx.db.prepare(
    'SELECT d.kind,d.person FROM sessions s JOIN devices d ON d.id=s.device WHERE token=? AND device=? AND browser=0 AND expires>? AND revoked=0',
  );
  function lookup(device: string, token: string) {
    try {
      return valid.get(hash(token), device, ctx.clock());
    } catch (error) {
      reportFault('relay', error);
      return undefined;
    }
  }
  const admitted = (device: string, token: string) => lookup(device, token)?.kind;
  function current(id: string) {
    const record = live.get(id);
    return record && !record.client.closed && admitted(relayDevice(id), record.token)
      ? record
      : undefined;
  }
  function refused(from: string, to: string, epoch: string) {
    if (!canRoute(from, to)) return 'no_access';
    const online = sessions(to);
    if (!online.length) return 'machine_offline';
    return online.some((s) => s.epoch === epoch) ? null : 'stale';
  }
  function publish(device: string, topic: string, value: unknown) {
    const session = current(device);
    if (!session) return;
    broker.publish(
      {
        cmd: 'publish',
        topic,
        payload: Buffer.from(JSON.stringify(value)),
        qos: 1,
        dup: false,
        retain: false,
      },
      (error) => {
        if (error) session.client.close();
      },
    );
  }
  function recheck() {
    for (const [id, session] of live) {
      if (!current(id)) {
        session.client.close();
        continue;
      }
      for (const [to, epoch] of session.peers) {
        const device = relayDevice(to);
        const reason = refused(relayDevice(id), device, epoch);
        if (reason) {
          session.peers.delete(to);
          publish(id, inbox(id), relayRefusal.parse({ refused: reason, to: device, epoch }));
        }
      }
    }
  }
  const broker = new Aedes({
    persistence: Object.assign(memory(), {
      async outgoingClearMessageId(client: Client) {
        if (!client.clean) throw Error('Persistent sessions unsupported');
      },
    }),
    connectTimeout: 5000,
    drainTimeout: 60000,
    maximumPacketSize: 1024 * 1024,
    maxSubscriptions: 2,
    maxClientsIdLength: 73,
    queueLimit: 64,
    concurrency: 0,
    preConnect(_client, packet, done) {
      const fits = packet.protocolVersion === 4 && packet.clean === true && !packet.will;
      if (!fits) refusals++;
      done(null, fits);
    },
    authenticate(client, user, pass, answer) {
      const done: typeof answer = (error, success) => {
        if (!success) refusals++;
        answer(error, success);
      };
      const token = pass?.toString('utf8');
      const login = relayLogin(client.id, user);
      if (!login || !token) return done(null, false);
      const { device, connection, epoch, previous } = login;
      const row = lookup(device, token);
      const kind = row?.kind;
      if (!kind || (connection && kind !== 'client')) return done(null, false);
      const ids = addresses.get(device) ?? new Set<string>();
      const old = live.get(client.id);
      if (
        (previous.length && old && !previous.includes(old.epoch)) ||
        (!old && ids.size >= CLIENT_CONNECTIONS) ||
        sessions(device).some((s) => s.epoch === epoch)
      )
        return done(Object.assign(Error('Connection refused'), { returnCode: 2 as const }), false);
      const person = String(row.person);
      const place = old?.place ?? connected(person);
      if (!place) return done(null, false);
      if (client.req) release.get(client.req)?.();
      ids.add(client.id);
      addresses.set(device, ids);
      live.set(client.id, {
        proof: login.proof,
        client,
        epoch,
        token,
        peers: new Map(),
        person,
        kind: String(kind),
        place,
        queued: new Map(),
        charge: createPacer(),
        paced: 0,
        forwarded: Promise.resolve(),
      });
      client.conn.once('close', () => remove(client));
      done(null, true);
    },
    authorizeSubscribe(client, sub, done) {
      const allowed =
        current(client.id)?.client === client &&
        sub.qos === 1 &&
        (sub.topic === inbox(client.id) || sub.topic === notices(relayDevice(client.id)));
      done(null, allowed ? sub : null);
    },
    authorizePublish(client, packet, done) {
      const sender = client && current(client.id);
      if (
        !client ||
        sender?.client !== client ||
        packet.retain ||
        packet.qos !== 1 ||
        packet.payload.length > 960 * 1024
      )
        return done(Error('Invalid packet'));
      const delay = sender.charge(packet.payload.length, ctx.clock(), sender.paced);
      if (delay === null) return done(Error('Rate limit'));
      try {
        const input = parseStrictJson(
          new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(packet.payload)),
        );
        if (packet.topic === admission(relayDevice(client.id))) {
          const { token, proof } = admissionRenewal.parse(input);
          if (!admitted(relayDevice(client.id), token)) return done(Error('Invalid admission'));
          sender.token = token;
          sender.proof = proof;
          packet.payload = Buffer.alloc(0);
        } else {
          const to = z.uuid().parse(packet.topic.split('/')[2]);
          const frame = frameSchema.parse(input);
          const { from, epoch } = frame;
          if (from !== relayDevice(client.id) || frame.senderEpoch || packet.topic !== inbox(to))
            return done(Error('Invalid sender'));
          const reason = refused(from, to, epoch);
          if (reason) {
            // MQTT 3 has no negative PUBACK. Route a refusal back on the same publish.
            packet.topic = inbox(client.id);
            packet.payload = Buffer.from(
              JSON.stringify(relayRefusal.parse({ refused: reason, to, epoch })),
            );
          } else {
            const receiver = target(to, epoch);
            if (!receiver) return done(Error('Offline'));
            packet.topic = inbox(receiver.client.id);
            if (from !== client.id)
              packet.payload = Buffer.from(JSON.stringify({ ...frame, senderEpoch: sender.epoch }));
            sender.peers.set(receiver.client.id, epoch);
            receiver.peers.set(client.id, sender.epoch);
          }
        }
      } catch {
        return done(Error('Invalid frame'));
      }
      // A frame that overtakes a held one is a gap to its reader, which ends every channel between them.
      if (delay || sender.paced) {
        sender.paced++;
        const due = new Promise((resolve) => setTimeout(resolve, delay).unref());
        sender.forwarded = Promise.all([sender.forwarded, due]).then(() => {
          sender.paced--;
          done(current(client.id)?.client === client ? null : Error('Expired admission'));
        });
        return;
      }
      done(null);
    },
    authorizeForward(client, packet) {
      if (current(client.id)?.client !== client) return null;
      if (packet.topic === notices(relayDevice(client.id))) return packet;
      const value = JSON.parse(packet.payload.toString());
      if (value.refused) return packet;
      const sender = value.senderEpoch
        ? target(value.from, value.senderEpoch)
        : current(value.from);
      const receiver = current(client.id);
      if (
        !sender ||
        !receiver ||
        receiver.epoch !== value.epoch ||
        !canRoute(value.from, relayDevice(client.id))
      )
        return null;
      return queue(sender, receiver, packet.payload as Buffer) ? packet : null;
    },
  });
  // A full queue ends its socket, so others who fill an Engine's faster than it reads would cut it off.
  function queue(sender: Live, receiver: Live, payload: Buffer) {
    const { person } = sender;
    if (receiver.kind !== 'engine' || person === receiver.person) return true;
    const mine = receiver.queued.get(person) ?? { bytes: 0, from: new Set<Client>() };
    receiver.queued.set(person, mine);
    mine.bytes += payload.length;
    mine.from.add(sender.client);
    const release = () => {
      mine.bytes -= payload.length;
      if (!mine.bytes) receiver.queued.delete(person);
    };
    let total = 0,
      most = mine;
    for (const other of receiver.queued.values()) {
      total += other.bytes;
      if (other.bytes > most.bytes) most = other;
    }
    if (total > OTHERS_QUEUE_BYTES) {
      for (const client of most.from) client.close();
      if (most === mine || total > OTHERS_QUEUE_CEILING) {
        sender.client.close();
        release();
        return false;
      }
    }
    sent.set(payload, release);
    return true;
  }
  let closing = false;
  function remove(client: Client) {
    const record = live.get(client.id);
    if (record?.client !== client) return;
    record.place.release();
    live.delete(client.id);
    const device = relayDevice(client.id);
    const ids = addresses.get(device);
    ids?.delete(client.id);
    if (!ids?.size) addresses.delete(device);
    if (!closing) recheck();
  }
  broker.on('clientDisconnect', remove);
  await broker.listen();
  function verify(req: IncomingMessage): boolean {
    if (
      req.headers.host !== new URL(origin).host ||
      (req.headers.origin && req.headers.origin !== origin) ||
      (req.headers.cookie && req.headers.origin !== origin)
    )
      return false;
    const direct = req.socket.remoteAddress ?? 'unknown';
    const header = req.headers['x-forwarded-for'];
    const ip =
      ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(direct) &&
      typeof header === 'string' &&
      isIP(header)
        ? header
        : direct;
    const free = anonymous.reserve(networkPrefix(ip));
    if (!free) return false;
    release.set(req, free);
    req.socket.once('close', free);
    return true;
  }
  const sockets = new WebSocketServer({
    server,
    path: '/v2/relay',
    perMessageDeflate: false,
    maxPayload: 1024 * 1024,
    verifyClient({ req }: { req: IncomingMessage }) {
      const accepted = verify(req);
      if (!accepted) refusals++;
      return accepted;
    },
  });
  const output = createRelayOutput();
  const waiting = new WeakSet<WebSocket>();
  sockets.on('connection', (socket, req) => {
    // A pong can be queued behind a large upload, before ws has a complete message.
    const progress = () => waiting.delete(socket);
    req.socket.on('data', progress);
    broker.handle(
      output(socket, progress, (chunk) => sent.get(chunk)?.()),
      req,
    );
  });
  const ping = setInterval(() => {
    for (const socket of sockets.clients)
      if (waiting.has(socket)) socket.terminate();
      else {
        waiting.add(socket);
        socket.ping();
      }
  }, 7500);
  return {
    recheck,
    connections: () => live.size,
    takeSentBytes: output.takeSentBytes,
    /** Connections refused since the last call. */
    takeRefusals() {
      const count = refusals;
      refusals = 0;
      return count;
    },
    devices: () => addresses.keys(),
    epoch: (device: string) => sessions(device)[0]?.epoch ?? null,
    location(device: string) {
      const connections = sessions(device).map(({ epoch, proof }) => ({ epoch, proof }));
      return { epoch: connections[0]?.epoch ?? null, connections };
    },
    notify(device: string, event: NetworkEvent) {
      if (event.t === 'signed-out') {
        for (const id of [...(addresses.get(device) ?? [])]) live.get(id)?.client.close();
        return;
      }
      const first = sessions(device)[0];
      if (first) publish(first.client.id, notices(device), networkEvent.parse(event));
    },
    async close() {
      closing = true;
      clearInterval(ping);
      const stopped = new Promise<void>((resolve) => sockets.close(() => resolve()));
      for (const s of sockets.clients) s.terminate();
      await stopped;
      await new Promise<void>((resolve) => broker.close(resolve));
    },
  };
}
