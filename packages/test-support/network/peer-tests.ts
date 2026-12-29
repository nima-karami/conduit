import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import type { AcceptedChannel, Channel, ChannelFrame } from '@conduit/protocol/network/channel';
import { createCloudCaller, requestAdmission } from '@conduit/protocol/network/cloud-caller';
import type { DeviceCertificate } from '@conduit/protocol/network/identity';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { relayTopics } from '@conduit/protocol/network/relay';
import { type FrameHeader, sealFrame } from '@conduit/protocol/network/seal';
import { webEncrypter, webSigner } from '@conduit/protocol/network/signed-encrypted';
import { createConnectionKey, verifyConnectionKey } from '@conduit/protocol/network/verify';
import { connectAsync, MqttClient } from 'mqtt';
import { vi } from 'vitest';
import type { TestCloud, TestDevice } from './test-cloud';

// Waiting. With a fake clock, `fetch` itself waits on timers, so the clock has to move while anything is awaited.

const realTimeout = setTimeout;
export const settle = (ms = 20) => new Promise<void>((resolve) => realTimeout(resolve, ms));
export async function until(what: () => boolean, ms = 8000) {
  const end = performance.now() + ms;
  while (!what()) {
    if (performance.now() > end) throw new Error(`Waited ${ms} ms for ${what}`);
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(5);
    await settle(5);
  }
}
export async function moving<T>(work: Promise<T>): Promise<T> {
  let waiting = true;
  const done = () => {
    waiting = false;
  };
  work.then(done, done);
  while (waiting) {
    await vi.advanceTimersByTimeAsync(1);
    await settle(1);
  }
  return work;
}
/** Clocks and timers of the devices and the Cloud move together; the sockets between them are real. */
export async function pass(cloud: TestCloud, ms: number) {
  await cloud.waitForWork();
  for (let remaining = ms; remaining > 0; remaining -= 1000) {
    await vi.advanceTimersByTimeAsync(Math.min(remaining, 1000));
    await cloud.waitForWork();
  }
}
export const fakeClock = () =>
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });

// Peers

type Accepted = { from: DeviceCertificate; channel: AcceptedChannel; got: string[] };
export function listen(peer: NetworkPeer, onMessage?: (body: string) => Promise<void>) {
  const accepted: Accepted[] = [];
  peer.accept((from, channel) => {
    const entry: Accepted = { from, channel, got: [] };
    accepted.push(entry);
    channel.onMessage((body) => {
      entry.got.push(body);
      return onMessage?.(body);
    });
  });
  return accepted;
}
export const online = (...peers: NetworkPeer[]) =>
  until(() => peers.every((peer) => peer.state() === 'online'));
export const closed = (channel: Channel) =>
  new Promise<string | null>((resolve) => channel.onClose(resolve));

/** A device that writes its own frames, to send what `connectNetworkPeer` never would. */
export async function rawDevice(
  cloud: TestCloud,
  device: TestDevice,
  target: TestDevice,
  page?: string,
) {
  const { origin } = cloud;
  const caller = createCloudCaller({ origin, token: async () => null });
  const admission = await requestAdmission(caller, origin, device.keys);
  if (!admission.ok) throw new Error(admission.error);
  const { token } = admission.value;
  const senderEpoch: string = crypto.randomUUID();
  const key = await createConnectionKey();
  const proof = await key.record(
    origin,
    device.id,
    senderEpoch,
    admission.value.expiresAt,
    device.keys.signKey,
  );
  const connectAs = (username: string) =>
    connectAsync(`${origin.replace('http', 'ws')}/v2/relay`, {
      protocolVersion: 4,
      clientId: page ? `${device.id}:${page}` : device.id,
      username: `${proof}:${username}`,
      password: token,
      reconnectPeriod: 0,
    });
  const client = await connectAs(senderEpoch);
  let open = true;
  client.on('close', () => {
    open = false;
  });
  let recipient: { epoch: string; encrypt: CryptoKey } | undefined;
  async function locate(epoch?: string) {
    const peers = createCloudCaller({ origin, token: async () => token });
    const answer = await peers.call('GET peers/:id', { params: { id: target.id } });
    if (!answer.ok) throw Error(answer.error);
    const connection = answer.value.connections.find(
      (c) => c.epoch === (epoch ?? answer.value.epoch),
    );
    if (!connection) throw Error('Missing target connection');
    const verified = await verifyConnectionKey(
      connection.proof,
      { sub: target.id, sign: target.sign, encrypt: target.encrypt },
      { origin, epoch: connection.epoch, now: Date.now() },
    );
    if (!verified) throw Error('Invalid target connection');
    recipient = { epoch: connection.epoch, encrypt: verified.encrypt };
    return recipient;
  }
  let sequence = 0;
  const deliver = (ciphertext: string, epoch: string) =>
    client.publishAsync(
      relayTopics.inbox(target.id),
      JSON.stringify({ from: device.id, epoch, ciphertext }),
      { qos: 1 },
    );
  return {
    token,
    senderEpoch,
    client,
    connectAs,
    deliver,
    isOpen: () => open,
    close: () => client.endAsync(true),
    async epoch() {
      return (await locate()).epoch;
    },
    async send(
      frame: ChannelFrame | { t: string },
      epoch: string,
      over: Partial<FrameHeader> = {},
    ) {
      const issuedAt = Date.now();
      const header: FrameHeader = {
        from: device.id,
        to: target.id,
        epoch,
        senderEpoch,
        sequence: ++sequence,
        issuedAt,
        expiresAt: issuedAt + 30_000,
        ...over,
      };
      const { encrypt } = recipient?.epoch === epoch ? recipient : await locate(epoch);
      const ciphertext = await sealFrame(
        header,
        frame,
        webSigner(device.keys.signKey),
        webEncrypter(encrypt),
      );
      await deliver(ciphertext, epoch);
      return ciphertext;
    },
  };
}
export const opening = (ch: number): ChannelFrame => ({
  t: 'open',
  ch,
  kind: 'terminal',
  name: `s${ch}`,
  protocol: 1,
});
/** The nth channel `from` may open to `to`: the lower device id has the odd numbers. */
export const channelNumber = (from: TestDevice, to: TestDevice, n: number) =>
  2 * n + (from.id < to.id ? 1 : 2);

/** The next peer that connects sends over a line that carries `speed` bytes a millisecond. Give it only one. */
export async function slowLine(cloud: TestCloud, speed: number): Promise<{ close(): void }> {
  const ends = new Set<() => void>();
  const line = createServer((socket) => {
    const relay = connect(Number(new URL(cloud.origin).port), '127.0.0.1');
    relay.pipe(socket);
    let waiting = Buffer.alloc(0);
    let last = performance.now();
    const carry = setInterval(() => {
      const now = performance.now();
      const bytes = Math.round((now - last) * speed);
      last = now;
      relay.write(waiting.subarray(0, bytes));
      waiting = waiting.subarray(bytes);
    }, 4);
    socket.on('data', (chunk: Buffer) => {
      waiting = Buffer.concat([waiting, chunk]);
    });
    const end = () => {
      clearInterval(carry);
      relay.destroy();
      socket.destroy();
    };
    ends.add(end);
    for (const one of [socket, relay]) one.on('close', end).on('error', end);
  });
  line.listen(0, '127.0.0.1');
  await once(line, 'listening');
  const address = line.address();
  if (!address || typeof address === 'string') throw new Error('No loopback port');
  const dial = MqttClient.prototype.connect;
  const dialing = vi.spyOn(MqttClient.prototype, 'connect').mockImplementationOnce(function (
    this: MqttClient,
  ) {
    this.options.port = address.port;
    return dial.call(this);
  });
  return {
    close() {
      dialing.mockRestore();
      for (const end of ends) end();
      line.close();
    },
  };
}
