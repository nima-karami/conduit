import * as z from '@conduit/protocol/zod-mini';
import { connect } from 'mqtt';
import {
  RECOVERY_TIMEOUT_MS,
  reconnectDelay,
  recoveryDelay,
  STABLE_CONNECTION_MS,
} from '../reconnect';
import { parseStrictJson } from '../strict-json';
import {
  type AcceptedChannel,
  type Channel,
  ChannelClosed,
  type ChannelFrame,
  type Channels,
  CLOCK_SKEW_MS,
  createChannels,
} from './channel';
import { type ChannelKind, channelName } from './channel-messages';
import { createCloudCaller, requestAdmission } from './cloud-caller';
import { type NetworkEvent, networkEvent } from './directory';
import {
  ADMISSION_LIFETIME_MS,
  type Admission,
  type CloudKeys,
  type DeviceCertificate,
} from './identity';
import { createPace } from './pace';
import type { ConnectNetworkPeer, NetworkPeer, NetworkPeerOptions } from './peer';
import { PAGE_HISTORY, relayFrame, relayRefusal, relayTopics } from './relay';
import type { NetworkErrorCode, NetworkResult } from './result';
import {
  createReplayGuard,
  FRAME_DELAY_MS,
  FRAME_LIFETIME_MS,
  openFrame,
  type ReplayGuard,
  sealFrame,
} from './seal';
import { createTurns, type FrameUse, type Turn, type Turns } from './turns';
import { createConnectionKey, verifyConnectionKey, verifyDeviceCertificate } from './verify';

const HANDSHAKE_MS = 15_000;
const WAKE_GAP_MS = 5000;
const WAKE_PING_MS = 3000;
const KEEPALIVE_SECONDS = 15;
/** Half of an admission's life, so there is as long again to retry before the relay lets go. */
const RENEW_AFTER_MS = ADMISSION_LIFETIME_MS / 2;
const RENEW_CHECK_MS = 5_000;
const RENEW_RETRY_MS = 5_000;
/** Judged by progress, not by one frame, so a slow uplink is slow instead of broken. */
const RELAY_STALL_MS = 30_000;
const PUBLISHES_AT_ONCE = 8;
/** The rest is for keys, confirmations and what keeps the link, so these needn't wait behind what is large. */
const BULK_AT_ONCE = 6;
/** Waiting to be opened, from one device. Only one that ignores `LINK_WINDOW_BYTES` gets this far. */
const UNREAD_BYTES = 16 * 1024 * 1024;
/** Sent to one device and not yet reported as opened. Half of the above, as a lost link starts over. */
const LINK_WINDOW_BYTES = UNREAD_BYTES / 2;
const REPORT_BYTES = LINK_WINDOW_BYTES / 4;
/** For a device that takes nothing: more than all channels' windows and their answers need. */
const WAITING_FRAMES = 8192;
// The peer normally renews halfway through its admission. Leave time for a
// directory timeout and another attempt before even a ping can outlive its proof.
const KEY_REFRESH_AHEAD_MS = 60_000;
const PING_EVERY_MS = 15_000;
/** Without a word from the other side since the ping, and in any case. */
const PING_SILENCE_MS = 30_000;
const PING_ANSWER_MS = 120_000;

/** Between the two ends of a link, beside the frames of its channels. */
const linkMessage = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('ping') }),
  z.strictObject({ t: z.literal('pong'), probe: z.optional(z.uuid()) }),
  /** Every frame up to this one has been opened. */
  z.strictObject({ t: z.literal('opened'), sequence: z.int().check(z.positive()) }),
  /** First after a refusal: this side has ended its channels, so what was lost before doesn't matter. */
  z.strictObject({
    t: z.literal('restart'),
    probe: z.optional(z.uuid()),
    highest: z.int().check(z.nonnegative()),
  }),
]);
type LinkMessage = z.infer<typeof linkMessage>;

/** Below the relay's limit for one WebSocket message, 1 MiB. */
const SOCKET_MESSAGE_BYTES = 512 * 1024;
/**
 * In browsers mqtt.js joins every packet that is waiting into one WebSocket message, and a few full frames
 * together are more than the relay takes. MQTT over WebSocket is a stream, so a message may end anywhere.
 */
function browserSocket(url: string, protocols: string[]): WebSocket {
  const socket = new WebSocket(url, protocols);
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    if (!(data instanceof Uint8Array)) return send(data);
    for (let at = 0; at < data.length; at += SOCKET_MESSAGE_BYTES)
      send(data.slice(at, at + SOCKET_MESSAGE_BYTES));
  };
  return socket;
}
/** Where mqtt.js uses the browser's own WebSocket. In Node it brings one that doesn't join packets. */
const inBrowser = 'document' in globalThis || 'WorkerGlobalScope' in globalThis;

class Refused extends Error {
  constructor(readonly code: NetworkErrorCode) {
    super(`Refused: ${code}`);
  }
}
class ConnectionLimit extends Refused {}
function need<T>(result: NetworkResult<T>): T {
  if (!result.ok) throw new Refused(result.error);
  return result.value;
}
const passing = new Set<NetworkErrorCode>(['cloud_unreachable', 'timeout', 'limit']);

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    if (signal.aborted) done();
  });
}
/** A broker can keep answering pings and still never acknowledge, so every step has its own limit. */
function within<T>(work: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const fail = () => finish(() => reject(new Refused('timeout')));
    const timer = setTimeout(fail, ms);
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', fail);
      settle();
    };
    signal.addEventListener('abort', fail, { once: true });
    if (signal.aborted) fail();
    work.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

/** Everything this connection knows about one other device, for one of that device's connections. */
type Link = {
  device: string;
  epoch: string;
  certificate: DeviceCertificate;
  encrypt: CryptoKey;
  keyExpiresAt: number;
  channels: Channels;
  open: number;
  sequence: number;
  /** The last sequence that arrived from the other side. */
  heard: number;
  heardAt: number;
  clockOffset?: number;
  probe?: { id: string; at: number };
  /** The certificate the other side already has from us. */
  shown: string | null;
  /** False after a refusal: ask the Cloud again before opening another channel. */
  current: boolean;
  /** Raised by a refusal, so frames still waiting for it are not sent afterwards. */
  round: number;
  waiting: Turns;
  /** Goes before `waiting` and past the window, or two full sides would wait for each other. */
  urgent: LinkMessage[];
  sending: boolean;
  /** Set by a refusal: the highest channel heard of, to be told before anything else. */
  restart: number | null;
  unopened: { sequence: number; bytes: number }[];
  /** Opened here since the last report. */
  unreported: number;
  pingedAt: number;
  /** When the relay took a ping that has no answer yet. */
  unanswered: number | null;
};
type Handlers = {
  refuse(error: unknown): boolean;
  accept: (from: DeviceCertificate, channel: AcceptedChannel) => void;
  event: (event: NetworkEvent) => void;
};
type Connection = {
  probe(unanswered: () => void): void;
  open(to: string, kind: ChannelKind, name: string): Promise<Channel>;
  ended: Promise<void>;
};

async function createConnection(
  options: NetworkPeerOptions,
  replay: ReplayGuard,
  handlers: Handlers,
  stop: AbortSignal,
  page: { id: string; previous: string[] },
): Promise<Connection> {
  const { origin, keys } = options;
  const windowBytes = Math.max(
    REPORT_BYTES,
    Math.min(options.sendWindowBytes || LINK_WINDOW_BYTES, LINK_WINDOW_BYTES),
  );
  const me = keys.id;
  const over = new AbortController();
  const { signal } = over;
  let admission: Admission | null = null;
  let admitting: Promise<Admission> | undefined;
  /** Shared, as after a sleep the renewal and every lookup need one at the same moment. */
  function readmit() {
    admitting ??= requestAdmission(cloud, origin, keys, signal)
      .then((result) => {
        admission = need(result);
        return admission;
      })
      .finally(() => {
        admitting = undefined;
      });
    return admitting;
  }
  const token = async (refused?: string) => {
    if (refused === undefined || refused !== admission?.token) return admission?.token ?? null;
    try {
      return (await readmit()).token;
    } catch (error) {
      if (handlers.refuse(error)) end();
      throw error instanceof Refused ? new ChannelClosed(error.code) : error;
    }
  };
  const cloud = createCloudCaller({ origin, token, ...options.cloudHooks });

  async function verify(
    jws: string,
    device: string,
    person?: string,
  ): Promise<NetworkResult<DeviceCertificate>> {
    let cloudKeys: CloudKeys;
    try {
      cloudKeys = await within(options.cloudKeys(), HANDSHAKE_MS, stop);
    } catch {
      return { ok: false, error: 'cloud_unreachable' };
    }
    const expected = { issuer: origin, now: Date.now(), skew: CLOCK_SKEW_MS, device, person };
    return verifyDeviceCertificate(jws, cloudKeys, expected);
  }
  async function ownCertificate() {
    const request = () => within(options.certificate(), HANDSHAKE_MS, stop);
    const jws = await request().catch((error) => {
      if (error instanceof ChannelClosed && error.code === 'expired' && !stop.aborted)
        return request();
      throw error;
    });
    return { jws, ...need(await verify(jws, me)) };
  }
  let own = await ownCertificate();
  admission = need(await requestAdmission(cloud, origin, keys, stop));
  /** By the clock that counts a sleep and the one that nobody can set back, whichever says more. */
  const stopwatch = () => {
    const wall = Date.now();
    const steady = performance.now();
    return () => Math.max(Date.now() - wall, performance.now() - steady);
  };
  let sinceAdmitted = stopwatch();
  stop.throwIfAborted();

  const frameClock = options.frameClock ?? (() => Date.now());
  const epoch = crypto.randomUUID();
  const address = own.kind === 'client' ? `${me}:${page.id}` : me;
  let liveKey: Awaited<ReturnType<typeof createConnectionKey>> | undefined =
    await createConnectionKey();
  const proof = await liveKey.record(origin, me, epoch, admission.expiresAt, keys.signKey);
  stop.throwIfAborted();
  const username = [proof, epoch, ...page.previous].join(':');
  // The relay can accept a socket even if its reply never reaches this page.
  if (address !== me) {
    page.previous.push(epoch);
    if (page.previous.length > PAGE_HISTORY) page.previous.splice(1, 1);
  }
  const client = connect(`${origin.replace(/^http/, 'ws')}/v2/relay`, {
    protocolVersion: 4,
    clientId: address,
    username,
    password: admission.token,
    clean: true,
    connectTimeout: HANDSHAKE_MS,
    reconnectPeriod: 0,
    queueQoSZero: false,
    keepalive: KEEPALIVE_SECONDS,
    // Browsers hold back the timers of a hidden tab for longer than the relay waits for a packet.
    timerVariant: 'auto',
    // How often it looks whether a full socket has room again. The second it waits by default is mostly idle.
    browserBufferTimeout: 20,
    ...(inBrowser ? { createWebsocket: browserSocket } : {}),
  });

  const key = (device: string, remote: string) => `${device}:${remote}`;
  const links = new Map<string, Link>();
  const lookups = new Map<string, Promise<NetworkResult<Link>>>();
  /** Whose each device is. Outlives its links, so a device can't come back as someone else's. */
  const owners = new Map<string, string>();
  const budgets = new Map<string, { used: number }>();

  function end() {
    if (signal.aborted) return;
    liveKey = undefined;
    over.abort(stop.reason);
    stop.removeEventListener('abort', end);
    for (const link of links.values()) drop(link);
    links.clear();
    // It is closed either way.
    void client.endAsync(true).catch(() => {});
  }
  const ended = new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
  function drop(link: Link) {
    link.round++;
    link.current = false;
    link.shown = null;
    link.waiting = createTurns();
    link.urgent = [];
    link.unopened = [];
    link.unanswered = null;
    link.restart = link.channels.lost();
  }

  // Outgoing

  let publishing = 0;
  let bulk = 0;
  const pace = createPace();
  /** `kept`: only for what is small. `takes` says whether what goes there is large. */
  type Place = { release: () => void; kept: boolean; takes: (large: boolean) => void };
  /** At most one of each link, so they take turns. */
  const waiters: { link: Link; go: (place: Place) => void }[] = [];
  let stall: ReturnType<typeof setTimeout> | undefined;
  let paced: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener('abort', () => {
    clearTimeout(stall);
    clearTimeout(paced);
    for (const { go } of waiters.splice(0)) go({ release() {}, kept: false, takes() {} });
  });
  const watch = () => {
    clearTimeout(stall);
    if (publishing && !signal.aborted) stall = setTimeout(end, RELAY_STALL_MS);
  };
  const urgent = (link: Link) =>
    link.restart !== null || link.urgent.length > 0 || (fits(link) && link.waiting.urgent);
  const fits = (link: Link) =>
    link.unopened.reduce((sum, frame) => sum + frame.bytes, 0) < windowBytes;
  const hasNext = (link: Link) => link.urgent.length > 0 || (link.waiting.size > 0 && fits(link));
  function admit() {
    clearTimeout(paced);
    while (publishing < PUBLISHES_AT_ONCE) {
      const wait = pace.wait();
      const kept = bulk >= BULK_AT_ONCE || wait > 0;
      const at = waiters.findIndex(({ link }) => !kept || urgent(link));
      const [next] = at < 0 ? [] : waiters.splice(at, 1);
      if (!next) {
        if (wait && waiters.length && !signal.aborted) paced = setTimeout(admit, wait);
        return;
      }
      // Until it is chosen, or places for several links would let too many large ones go.
      let large = !kept;
      publishing++;
      if (large) bulk++;
      if (publishing === 1) watch();
      next.go({
        kept,
        takes(isLarge) {
          if (!large || isLarge) return;
          large = false;
          bulk--;
          admit();
        },
        release() {
          publishing--;
          if (large) bulk--;
          watch();
          admit();
        },
      });
    }
  }
  function place(link: Link): Promise<Place> {
    return new Promise((go) => {
      waiters.push({ link, go });
      admit();
    });
  }

  /** False when nothing can be sent to it any more. */
  async function ready(link: Link): Promise<boolean> {
    const { round } = link;
    const dead = () =>
      signal.aborted || links.get(key(link.device, link.epoch)) !== link || link.round !== round;
    if (dead()) return false;
    // Nobody would accept the frame, and nobody would say so. Connecting again asks for a new certificate.
    if (own.exp <= Date.now()) {
      end();
      return false;
    }
    if (options.revoked?.(link.device)) {
      drop(link);
      return false;
    }
    if (link.keyExpiresAt <= Date.now() || link.certificate.exp <= Date.now() + FRAME_LIFETIME_MS) {
      await lookup(link.device, link.epoch);
      if (dead()) return false;
      if (link.keyExpiresAt <= Date.now() || link.certificate.exp <= Date.now()) {
        drop(link);
        return false;
      }
    }
    return true;
  }
  type Sent = Turn | { frame: LinkMessage; large: false };
  /** In a place of its own, which it gives back once the relay has the frame. */
  async function transmit(
    link: Link,
    { frame: payload, large }: Sent,
    release: () => void,
  ): Promise<void> {
    const { round } = link;
    const dead = () =>
      signal.aborted || links.get(key(link.device, link.epoch)) !== link || link.round !== round;
    let sent = false;
    try {
      if (dead()) return;
      if (options.revoked?.(link.device) || link.keyExpiresAt <= Date.now()) return drop(link);
      const issuedAt = frameClock();
      if (issuedAt >= own.exp) return end();
      const shown = own.jws;
      const sequence = ++link.sequence;
      const ciphertext = await sealFrame(
        {
          from: me,
          to: link.device,
          epoch: link.epoch,
          senderEpoch: epoch,
          sequence,
          issuedAt,
          expiresAt: Math.min(issuedAt + FRAME_LIFETIME_MS, own.exp, link.certificate.exp),
          ...(link.shown === shown ? {} : { certificate: shown }),
        },
        payload,
        keys.signKey,
        link.encrypt,
      );
      if (dead()) return;
      if (own.exp <= Date.now()) return end();
      if (link.keyExpiresAt <= Date.now()) return drop(link);
      link.shown = shown;
      link.unopened.push({ sequence, bytes: ciphertext.length });
      sent = true;
      const frame = JSON.stringify({ from: me, epoch: link.epoch, ciphertext });
      const arrived = pace.sent(frame.length, large);
      const taken = () => {
        arrived();
        release();
        if (!dead() && linkMessage.safeParse(payload).data?.t === 'ping')
          link.unanswered = Date.now();
      };
      // Not awaited: the next frame of this link may be sealed while the relay takes this one.
      client.publishAsync(relayTopics.inbox(link.device), frame, { qos: 1 }).then(taken, end);
    } finally {
      if (!sent) release();
    }
  }
  function nextFor(link: Link, kept: boolean): Sent | undefined {
    if (link.restart !== null && hasNext(link)) {
      const highest = link.restart;
      link.restart = null;
      return { frame: { t: 'restart', highest }, large: false };
    }
    const frame = link.urgent.shift();
    if (frame) return { frame, large: false };
    return fits(link) ? link.waiting.next(kept) : undefined;
  }
  async function send(link: Link) {
    if (link.sending) return;
    link.sending = true;
    try {
      while (hasNext(link)) {
        const { round } = link;
        if (!(await ready(link))) {
          if (link.round === round) return;
          continue;
        }
        // Chosen only now: while it waited for its place, a key may have been pressed.
        const { release, kept, takes } = await place(link);
        let next: Sent | undefined;
        try {
          if (link.round === round && !signal.aborted) next = nextFor(link, kept);
        } finally {
          // Also when asking whether it may go fails, or the place would be lost to every link.
          if (next === undefined) release();
        }
        if (!next) continue;
        takes(next.large);
        await transmit(link, next, release);
      }
    } catch {
      // A frame that can't be sealed would leave a hole in its channel, so the channels end instead.
      drop(link);
    } finally {
      link.sending = false;
    }
  }
  function post(link: Link, frame: ChannelFrame, use: FrameUse) {
    if (link.waiting.size >= WAITING_FRAMES) return drop(link);
    link.waiting.add(frame, use);
    void send(link);
    admit();
  }
  function tell(link: Link, message: LinkMessage) {
    if (link.urgent.length >= WAITING_FRAMES) return drop(link);
    link.urgent.push(message);
    void send(link);
    admit();
  }

  // Links

  function lookup(device: string, remote?: string): Promise<NetworkResult<Link>> {
    const address = key(device, remote ?? '');
    const running = lookups.get(address);
    if (running) return running;
    const started = ask(device, remote).finally(() => lookups.delete(address));
    lookups.set(address, started);
    return started;
  }
  async function ask(device: string, remote?: string): Promise<NetworkResult<Link>> {
    // A later lookup may already have found a newly opened tab when this answer arrives.
    const before = [...links.values()].filter((link) => link.device === device);
    const answer = await cloud.call('GET peers/:id', { params: { id: device }, signal });
    if (signal.aborted) return { ok: false, error: 'cloud_unreachable' };
    if (!answer.ok) {
      if (!passing.has(answer.error))
        for (const link of before) if (links.get(key(device, link.epoch)) === link) drop(link);
      return answer;
    }
    const epochs = answer.value.connections.map((c) => c.epoch);
    const selected = remote ?? answer.value.epoch;
    for (const link of before) {
      const address = key(device, link.epoch);
      if (links.get(address) === link && !epochs.includes(link.epoch)) {
        drop(link);
        links.delete(address);
      }
    }
    const known = selected ? links.get(key(device, selected)) : undefined;
    const refuse = (error: NetworkErrorCode): NetworkResult<Link> => {
      if (known && !passing.has(error)) drop(known);
      return { ok: false, error };
    };
    if (answer.value.revoked || options.revoked?.(device)) return refuse('no_access');
    if (!selected || !epochs.includes(selected)) return refuse('machine_offline');
    const certificate = await verify(answer.value.certificate, device, owners.get(device));
    if (!certificate.ok) return refuse(certificate.error);
    owners.set(device, certificate.value.person);
    const record = answer.value.connections.find((c) => c.epoch === selected);
    if (!record) return refuse('no_access');
    const verified = await verifyConnectionKey(record.proof, certificate.value, {
      origin,
      epoch: selected,
      now: Date.now(),
    });
    if (!verified.ok) return refuse(verified.error);
    const { encrypt, expiresAt: keyExpiresAt } = verified.value;
    if (signal.aborted) return { ok: false, error: 'cloud_unreachable' };
    if (known) {
      Object.assign(known, {
        certificate: certificate.value,
        encrypt,
        keyExpiresAt,
        current: true,
      });
      return { ok: true, value: known };
    }
    const budget = budgets.get(device) ?? { used: 0 };
    budgets.set(device, budget);
    const link: Link = {
      device,
      epoch: selected,
      certificate: certificate.value,
      encrypt,
      keyExpiresAt,
      channels: createChannels({
        first: me < device,
        budget,
        epochs: { mine: epoch, theirs: selected },
        acceptFrom: own.kind === 'engine' ? certificate.value.kind : undefined,
        post: (frame, use) => post(link, frame, use),
        closedThere: (ch) => link.waiting.drop(ch),
        accept: (channel) => {
          count(link, channel);
          try {
            handlers.accept(link.certificate, channel);
          } catch {
            // As in channel.ts: the other side learns of a listener's failure as a closed channel.
            channel.close('invalid');
          }
        },
      }),
      open: 0,
      sequence: 0,
      heard: 0,
      heardAt: Date.now(),
      shown: null,
      current: true,
      round: 0,
      waiting: createTurns(),
      urgent: [],
      sending: false,
      restart: null,
      unopened: [],
      unreported: 0,
      pingedAt: Date.now(),
      unanswered: null,
    };
    links.set(key(device, selected), link);
    return { ok: true, value: link };
  }
  function count(link: Link, channel: Channel) {
    link.open++;
    channel.onClose(() => {
      link.open--;
    });
  }

  /** Connections a device named that weren't its own. An epoch is registered before it can send, so that's final. */
  const wrong = new Map<string, Set<string>>();
  /** The link for a sender's connection. An answer asked for before the frame came may be too old. */
  async function linkFor(device: string, theirs: string, stamp?: string): Promise<Link | null> {
    if (stamp && stamp !== theirs) return null;
    await lookups.get(key(device, ''));
    for (let attempt = 0; !signal.aborted; attempt++) {
      const known = links.get(key(device, theirs));
      if (known?.current && known.keyExpiresAt > Date.now()) return known;
      const mistakes = wrong.get(device);
      if (mistakes?.has(theirs)) return null;
      // Each made-up connection makes only the device that named it wait longer.
      if (mistakes) await wait(reconnectDelay(mistakes.size - 1), signal);
      const result = await lookup(device, theirs);
      if (result.ok) {
        if (result.value.epoch === theirs) {
          wrong.delete(device);
          return result.value;
        }
        wrong.set(device, new Set(mistakes).add(theirs));
        return null;
      }
      if (result.error === 'machine_offline') {
        // A stamped page was live when it sent. Discard its queue without delaying its siblings.
        if (stamp) {
          const departed = senders.get(key(device, stamp));
          if (departed) departed.refused = true;
        } else wrong.set(device, new Set(mistakes).add(theirs));
      }
      if (!passing.has(result.error)) return null;
      await wait(reconnectDelay(attempt), signal);
    }
    return null;
  }

  // Incoming

  async function verifyPatiently(jws: string, device: string) {
    for (let attempt = 0; ; attempt++) {
      const result = await verify(jws, device);
      if (result.ok || !passing.has(result.error) || signal.aborted) return result;
      await wait(reconnectDelay(attempt), signal);
    }
  }
  let revokedKnownAt = options.revokedKnown ? Infinity : -Infinity;
  void options.revokedKnown?.then(() => {
    revokedKnownAt = frameClock();
  });
  async function receive(
    frame: { from: string; epoch: string; senderEpoch?: string; ciphertext: string },
    now: number,
  ) {
    const { from } = frame;
    if (frame.epoch !== epoch || from === me) return;
    if (now < revokedKnownAt) {
      // Dropped here, nobody would tell the sender, and its channels stand still until a ping shows the gap.
      await options.revokedKnown;
      // Too late for a keystroke: the person may have given up on it.
      if (signal.aborted || revokedKnownAt - now >= FRAME_DELAY_MS) return;
    }
    if (options.revoked?.(from)) {
      for (const link of links.values()) if (link.device === from) drop(link);
      return;
    }
    if (!liveKey) return;
    const opened = await openFrame(
      frame.ciphertext,
      {
        from,
        to: me,
        epoch,
        now,
        certificate: async (header) => {
          if (header.certificate) return verifyPatiently(header.certificate, from);
          const link = await linkFor(from, header.senderEpoch, frame.senderEpoch);
          return link ? { ok: true, value: link.certificate } : { ok: false, error: 'no_access' };
        },
      },
      liveKey.decrypt,
    );
    if (!opened.ok || signal.aborted) return;
    const { header, payload, certificate } = opened.value;
    const link = await linkFor(from, header.senderEpoch, frame.senderEpoch);
    if (!link || certificate.person !== link.certificate.person) return;
    if (senders.get(key(from, frame.senderEpoch ?? ''))?.refused) return;
    if (!replay.accept(header, now)) return;
    const message = linkMessage.safeParse(payload).data;
    // Only a timely answer to our own fresh probe may move the estimate backwards.
    const elapsed = link.probe ? now - link.probe.at : Infinity;
    const prompt =
      message?.t === 'pong' &&
      link.probe &&
      message.probe === link.probe.id &&
      elapsed >= 0 &&
      elapsed < FRAME_DELAY_MS;
    const offset = Math.max(
      prompt ? -CLOCK_SKEW_MS : (link.clockOffset ?? -CLOCK_SKEW_MS),
      header.issuedAt - now,
    );
    const senderNow = now + offset;
    if (senderNow >= header.expiresAt || senderNow - header.issuedAt >= FRAME_DELAY_MS) {
      if (elapsed < 0 || elapsed >= FRAME_DELAY_MS) {
        drop(link);
        link.probe = { id: crypto.randomUUID(), at: frameClock() };
        const highest = link.restart ?? 0;
        link.restart = null;
        tell(link, { t: 'restart', highest, probe: link.probe.id });
      }
      return;
    }
    link.probe = undefined;
    link.clockOffset = offset;
    if (certificate.exp > link.certificate.exp) {
      link.certificate = certificate;
    }
    const whole = header.sequence === link.heard + 1 || message?.t === 'restart';
    link.heard = header.sequence;
    link.heardAt = Date.now();
    link.unreported += frame.ciphertext.length;
    // What was lost may be a keystroke, an answer or a `close`. Nobody knows, so no channel goes on.
    if (!whole) link.channels.reset('machine_offline');
    if (!whole || link.unreported >= REPORT_BYTES) {
      link.unreported = 0;
      tell(link, { t: 'opened', sequence: header.sequence });
    }
    switch (message?.t) {
      case undefined:
        return link.channels.receive(payload);
      case 'ping':
        return tell(link, { t: 'pong' });
      case 'pong':
        link.unanswered = null;
        return;
      case 'restart':
        if (message.probe) tell(link, { t: 'pong', probe: message.probe });
        return link.channels.restarted(message.highest);
      case 'opened':
        link.unopened = link.unopened.filter((sent) => sent.sequence > message.sequence);
        void send(link);
    }
  }
  function refused(refusal: { to: string; epoch: string }) {
    const link = links.get(key(refusal.to, refusal.epoch));
    if (link?.epoch === refusal.epoch) drop(link);
  }

  type Sender = { bytes: number; refused: boolean; last: Promise<void> };
  const senders = new Map<string, Sender>();
  function take(topic: string, bytes: Uint8Array) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (topic === relayTopics.notices(me)) {
      handlers.event(networkEvent.parse(parseStrictJson(text)));
      return;
    }
    if (topic !== relayTopics.inbox(address)) return;
    const message = parseStrictJson(text);
    const refusal = relayRefusal.safeParse(message);
    if (refusal.success) return refused(refusal.data);
    const frame = relayFrame.parse(message);
    const { from } = frame;
    const source = key(from, frame.senderEpoch ?? '');
    const sender = senders.get(source) ?? { bytes: 0, refused: false, last: Promise.resolve() };
    senders.set(source, sender);
    if (sender.refused) return;
    if (sender.bytes + bytes.length > UNREAD_BYTES) {
      // All it has waiting is dropped. The gap ends its channels, and once that's done it may start again.
      sender.refused = true;
      for (const link of links.values())
        if (link.device === from && (!frame.senderEpoch || link.epoch === frame.senderEpoch))
          link.channels.reset('limit');
      return;
    }
    const now = frameClock();
    sender.bytes += bytes.length;
    // In order for each sender. One sender's slow lookup doesn't hold up the others.
    const next = sender.last
      .then(() => (sender.refused ? undefined : receive(frame, now)))
      // A frame that can't be read is dropped, and the gap shows in the next one.
      .catch(() => {})
      .finally(() => {
        sender.bytes -= bytes.length;
        if (sender.last === next) senders.delete(source);
      });
    sender.last = next;
  }
  client.handleMessage = (packet, done) => {
    if (!signal.aborted) {
      try {
        const { payload } = packet;
        take(
          packet.topic,
          typeof payload === 'string' ? new TextEncoder().encode(payload) : payload,
        );
      } catch {
        // Not something this version understands. What is wrong with it is nobody's to log.
      }
    }
    // Never held back: refusals, acknowledgements and other devices come over the same socket.
    done();
  };

  // Lifetime

  async function renew() {
    while (!signal.aborted) {
      // In short waits, as a timer doesn't count the time a computer sleeps, and an admission does.
      for (let left = Infinity; left > 0 && !signal.aborted; ) {
        left = RENEW_AFTER_MS - sinceAdmitted();
        if (left > 0) await wait(Math.min(left, RENEW_CHECK_MS), signal);
      }
      while (!signal.aborted) {
        try {
          const next = await readmit();
          const received = stopwatch();
          if (!liveKey) return;
          const proof = await liveKey.record(origin, me, epoch, next.expiresAt, keys.signKey);
          await within(
            client.publishAsync(
              relayTopics.admission(me),
              JSON.stringify({ token: next.token, proof }),
              {
                qos: 1,
              },
            ),
            HANDSHAKE_MS,
            signal,
          );
          sinceAdmitted = received;
          break;
        } catch (error) {
          if (handlers.refuse(error)) return end();
          if (sinceAdmitted() >= ADMISSION_LIFETIME_MS) return end();
          await wait(RENEW_RETRY_MS, signal);
        }
      }
      // A certificate that couldn't be renewed yet still counts until it ends.
      if (!signal.aborted) own = await ownCertificate().catch(() => own);
    }
  }

  client.on('error', (error) => {
    if ('code' in error && error.code === 2) handlers.refuse(new ConnectionLimit('limit'));
    end();
  });
  client.on('close', end);
  stop.addEventListener('abort', end, { once: true });
  if (stop.aborted) end();
  try {
    await within(
      new Promise<void>((resolve) => {
        client.once('connect', () => {
          if (!signal.aborted && address !== me) page.previous = [epoch];
          resolve();
        });
      }),
      HANDSHAKE_MS,
      signal,
    );
    await within(
      client.subscribeAsync([relayTopics.inbox(address), relayTopics.notices(me)], { qos: 1 }),
      HANDSHAKE_MS,
      signal,
    );
    signal.throwIfAborted();
    options.onRelayOnline?.(admission);
  } catch (error) {
    end();
    throw error;
  }
  void renew();
  const check = setInterval(() => {
    const now = Date.now();
    if (own.exp <= now) return end();
    for (const link of links.values()) {
      if (link.open === 0) {
        link.unanswered = null;
        continue;
      }
      if (options.revoked?.(link.device) || link.keyExpiresAt <= now) {
        drop(link);
        continue;
      }
      // A transient failure or an unchanged record leaves the next tick to
      // retry. lookup shares outstanding work with sends and incoming frames.
      if (link.keyExpiresAt <= now + KEY_REFRESH_AHEAD_MS)
        void lookup(link.device, link.epoch).catch(() => drop(link));
      if (link.unanswered === null) {
        if (now - link.pingedAt < PING_EVERY_MS) continue;
        link.pingedAt = now;
        tell(link, { t: 'ping' });
      } else if (
        now - Math.max(link.unanswered, link.heardAt) >= PING_SILENCE_MS ||
        now - link.unanswered >= PING_ANSWER_MS
      )
        drop(link);
    }
  }, PING_EVERY_MS / 3);
  signal.addEventListener('abort', () => clearInterval(check), { once: true });

  let probeTimer: ReturnType<typeof setTimeout> | undefined;
  function cancelProbe() {
    clearTimeout(probeTimer);
    probeTimer = undefined;
  }
  signal.addEventListener('abort', cancelProbe, { once: true });
  // MQTT replies to pings in order, without an id. An older ping may already be on the wire.
  let pings = 0;
  let pongs = 0;
  let beforeProbe = 0;
  client.on('packetsend', (packet) => {
    if (packet.cmd === 'pingreq') pings++;
  });
  client.on('packetreceive', (packet) => {
    if (packet.cmd === 'pingresp' && ++pongs <= beforeProbe) return;
    if (probeTimer) cancelProbe();
  });
  return {
    ended,
    probe(unanswered) {
      if (signal.aborted || probeTimer) return;
      beforeProbe = pings;
      // The ping queues behind the upload. Even an empty stream can have writes in the
      // kernel waiting for the relay's PUBACK, so allow one keepalive for those too.
      const queued = () =>
        client.stream.writableLength + (client.stream.socket?.bufferedAmount ?? 0);
      let previous = queued();
      const uploading = publishing > 0;
      const until = Date.now() + KEEPALIVE_SECONDS * 1000;
      function check() {
        const left = until - Date.now();
        const bytes = queued();
        const draining = bytes < previous;
        const inFlight = uploading && bytes === 0;
        if (left <= 0 || (!draining && !inFlight)) return unanswered();
        previous = bytes;
        probeTimer = setTimeout(check, Math.min(left, WAKE_PING_MS));
      }
      probeTimer = setTimeout(check, WAKE_PING_MS);
      client.sendPing();
    },
    async open(to, kind, name) {
      const known = [...links.values()].find((link) => link.device === to && link.current);
      const link = known?.current ? known : need(await lookup(to));
      if (signal.aborted) throw new Refused('cloud_unreachable');
      if (options.revoked?.(to)) throw new Refused('no_access');
      const channel = link.channels.open(kind, name);
      count(link, channel);
      return channel;
    },
  };
}

/** One listener's mistake reaches whoever watches for uncaught errors, and nothing else. */
function call(listener: () => void) {
  try {
    listener();
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
  }
}

export const connectNetworkPeer: ConnectNetworkPeer = (options): NetworkPeer => {
  let page = { id: options.connectionId ?? crypto.randomUUID(), previous: [] as string[] };
  const stop = new AbortController();
  const replay = createReplayGuard();
  const events = new Set<(event: NetworkEvent) => void>();
  const states = new Set<() => void>();
  let accept: ((from: DeviceCertificate, channel: AcceptedChannel) => void) | null = null;
  let state: ReturnType<NetworkPeer['state']> = 'connecting';
  let connection: Connection | null = null;
  function become(next: typeof state) {
    if (state === next) return;
    state = next;
    for (const listener of [...states]) call(listener);
  }
  let refusal: NetworkErrorCode | undefined;
  const handlers: Handlers = {
    refuse(error) {
      if (stop.signal.aborted) return true;
      if (error instanceof ConnectionLimit) {
        refusal = 'limit';

        return true;
      }
      if (
        !(error instanceof Refused || error instanceof ChannelClosed) ||
        (error.code !== 'no_access' && error.code !== 'signed_out')
      )
        return false;
      refusal = error.code;
      stop.abort();
      handlers.event({ t: 'signed-out' });
      return true;
    },
    accept: (from, channel) => (accept ? accept(from, channel) : channel.close('not_found')),
    event: (event) => {
      for (const listener of [...events]) call(() => listener(event));
    },
  };
  let cycle = new AbortController();
  let lastWake = -Infinity;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let visibilityOnly = true;
  function requestWake(fromPage: boolean) {
    if (stop.signal.aborted || refusal === 'limit') return;
    if (
      fromPage &&
      (state === 'online' ||
        (typeof document !== 'undefined' && document.visibilityState !== 'visible'))
    )
      return;
    const now = Date.now();
    const elapsed = now - lastWake;
    if (elapsed >= 0 && elapsed < WAKE_GAP_MS) {
      visibilityOnly &&= fromPage;
      scheduled ??= setTimeout(() => {
        scheduled = undefined;
        const pageOnly = visibilityOnly;
        visibilityOnly = true;
        requestWake(pageOnly);
      }, WAKE_GAP_MS - elapsed);
      return;
    }
    clearTimeout(scheduled);
    scheduled = undefined;
    visibilityOnly = true;
    // An address change doesn't tell us which route a bounded dial is using.
    if (state === 'connecting') return;
    lastWake = now;
    const current = cycle;
    if (connection) connection.probe(() => current.abort());
    else current.abort();
  }
  const wake = () => requestWake(false);
  const visible = () => requestWake(true);
  const detach = options.onNetworkChange?.(wake);
  globalThis.addEventListener?.('online', wake);
  globalThis.addEventListener?.('pageshow', visible);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visible);
  stop.signal.addEventListener(
    'abort',
    () => {
      clearTimeout(scheduled);
      detach?.();
      globalThis.removeEventListener?.('online', wake);
      globalThis.removeEventListener?.('pageshow', visible);
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', visible);
    },
    { once: true },
  );
  async function dial(signal: AbortSignal) {
    const deadline = new AbortController();
    const timer = setTimeout(
      () => deadline.abort(new DOMException('No answer in time', 'TimeoutError')),
      RECOVERY_TIMEOUT_MS,
    );
    try {
      return await createConnection(
        options,
        replay,
        handlers,
        AbortSignal.any([signal, deadline.signal]),
        page,
      );
    } finally {
      clearTimeout(timer);
    }
  }
  async function run() {
    for (let attempt = 0; !stop.signal.aborted; attempt++) {
      cycle = new AbortController();
      const signal = AbortSignal.any([stop.signal, cycle.signal]);
      become('connecting');
      try {
        connection = await dial(signal);
        if (signal.aborted) throw new Refused('timeout');
        const since = Date.now();
        become('online');
        await connection.ended;
        if (Date.now() - since >= STABLE_CONNECTION_MS) attempt = 0;
      } catch (error) {
        handlers.refuse(error);
      }
      connection = null;
      become('offline');
      if (refusal === 'limit' && !stop.signal.aborted) {
        await new Promise<void>((resolve) => {
          const cancel = () => resolve();
          stop.signal.addEventListener('abort', cancel, { once: true });
          const refusedPage = page;
          options.onConnectionLimit?.(() => {
            if (stop.signal.aborted || page !== refusedPage) return;
            stop.signal.removeEventListener('abort', cancel);
            page = { id: crypto.randomUUID(), previous: [] };
            refusal = undefined;
            resolve();
          });
        });
        attempt = -1;
      } else {
        await wait(recoveryDelay(attempt), signal);
        if (cycle.signal.aborted) attempt = -1;
      }
    }
  }
  const running = run();
  function close() {
    stop.abort();
    options.signal?.removeEventListener('abort', close);
    return running;
  }
  options.signal?.addEventListener('abort', close, { once: true });
  if (options.signal?.aborted) void close();

  function settled(): Promise<void> {
    return new Promise((resolve) => {
      const check = () => {
        if (state === 'connecting' && !stop.signal.aborted) return;
        states.delete(check);
        resolve();
      };
      states.add(check);
      check();
    });
  }
  return {
    device: options.keys.id,
    async open(to, kind, name) {
      if (to === options.keys.id || !channelName[kind].safeParse(name).success)
        throw new ChannelClosed('invalid');
      await settled();
      if (refusal) throw new ChannelClosed(refusal);
      if (!connection) throw new ChannelClosed('cloud_unreachable');
      try {
        return await connection.open(to, kind, name);
      } catch (error) {
        throw error instanceof Refused ? new ChannelClosed(error.code) : error;
      }
    },
    accept(listener) {
      accept = listener;
    },
    onEvent(listener) {
      events.add(listener);
      return () => events.delete(listener);
    },
    state: () => state,
    onState(listener) {
      states.add(listener);
      return () => states.delete(listener);
    },
    close,
  };
};
