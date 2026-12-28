import {
  type AcceptedChannel,
  ChannelClosed,
  type Channels,
  createChannels,
} from '@conduit/protocol/network/channel';
import { channelName } from '@conduit/protocol/network/channel-messages';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import {
  CERTIFICATE_LIFETIME_MS,
  type DeviceCertificate,
  type DeviceKind,
} from '@conduit/protocol/network/identity';
import type { NetworkPeer } from '@conduit/protocol/network/peer';

export type PairSide = {
  peer: NetworkPeer;
  certificate: DeviceCertificate;
  notify(event: NetworkEvent): void;
  goOffline(): void;
  goOnline(): void;
};
export type PeerPair = {
  a: PairSide;
  b: PairSide;
  /** False is what the Cloud's `canRoute` says when neither may reach the other. Open channels end. */
  setPath(open: boolean): void;
  close(): Promise<void>;
};

type Side = PairSide & {
  other: Side;
  state: ReturnType<NetworkPeer['state']>;
  closed: boolean;
  change(state: Side['state']): void;
  accept: ((from: DeviceCertificate, channel: AcceptedChannel) => void) | null;
  channels: Channels;
};

const emptyKey = { kty: 'EC', crv: 'P-256' } as const;

/**
 * Two connected peers in memory, for tests about what travels in channels. Frames go through JSON and arrive
 * later, as on the wire. There are no keys and no clock here: `createTestCloud` has the real ones.
 */
export function connectPeerPair(
  options: { a?: Partial<DeviceCertificate>; b?: Partial<DeviceCertificate> } = {},
): PeerPair {
  let path = true;
  let connection = 0;

  function side(kind: DeviceKind, letter: string, over: Partial<DeviceCertificate> = {}): Side {
    const iat = Date.now();
    const key = { ...emptyKey, x: `${letter.repeat(42)}A`, y: `${letter.repeat(42)}A` };
    const certificate: DeviceCertificate = {
      iss: 'http://127.0.0.1',
      sub: crypto.randomUUID(),
      person: crypto.randomUUID(),
      kind,
      sign: key,
      encrypt: { ...key, y: `${letter.repeat(42)}E` },
      iat,
      exp: iat + CERTIFICATE_LIFETIME_MS,
      serial: crypto.randomUUID(),
      ...over,
    };
    const events = new Set<(event: NetworkEvent) => void>();
    const states = new Set<() => void>();
    const self: Side = {
      certificate,
      state: 'online',
      closed: false,
      accept: null,
      // Both are set below, once there are two sides.
      other: undefined as never,
      channels: undefined as never,
      change(state) {
        if (self.state === state) return;
        self.state = state;
        for (const listener of [...states]) listener();
      },
      notify(event) {
        if (self.state !== 'online') return;
        for (const listener of [...events]) listener(event);
      },
      goOffline() {
        disconnect();
        self.change('offline');
      },
      goOnline() {
        if (!self.closed) self.change('online');
      },
      peer: {
        device: certificate.sub,
        async open(to, kind, name) {
          if (to === certificate.sub || !channelName[kind].safeParse(name).success)
            throw new ChannelClosed('invalid');
          if (self.state !== 'online') throw new ChannelClosed('cloud_unreachable');
          if (to !== self.other.certificate.sub || !path) throw new ChannelClosed('no_access');
          if (self.other.state !== 'online') throw new ChannelClosed('machine_offline');
          return self.channels.open(kind, name);
        },
        accept(listener) {
          self.accept = listener;
        },
        onEvent(listener) {
          events.add(listener);
          return () => events.delete(listener);
        },
        state: () => self.state,
        onState(listener) {
          states.add(listener);
          return () => states.delete(listener);
        },
        async close() {
          self.closed = true;
          self.goOffline();
        },
      },
    };
    return self;
  }
  const a = side('client', 'a', options.a);
  const b = side('engine', 'b', options.b);
  if (a.certificate.sub === b.certificate.sub) throw new Error('Two devices need two ids');
  a.other = b;
  b.other = a;

  function join() {
    const current = ++connection;
    for (const self of [a, b])
      self.channels = createChannels({
        first: self.certificate.sub < self.other.certificate.sub,
        post(frame) {
          const text = JSON.stringify(frame);
          setImmediate(() => {
            if (current === connection) self.other.channels.receive(JSON.parse(text));
          });
        },
        accept(channel) {
          if (!self.accept) return channel.close('not_found');
          try {
            self.accept(self.other.certificate, channel);
          } catch {
            // As in connect-peer.ts: a listener's failure shows as a closed channel.
            channel.close('invalid');
          }
        },
      });
  }
  /** What is on its way is lost, as when a socket closes. */
  function disconnect() {
    const { channels: ours } = a;
    const { channels: theirs } = b;
    join();
    ours.lost();
    theirs.lost();
  }
  join();
  return {
    a,
    b,
    setPath(open) {
      path = open;
      if (!open) disconnect();
    },
    async close() {
      await a.peer.close();
      await b.peer.close();
    },
  };
}
