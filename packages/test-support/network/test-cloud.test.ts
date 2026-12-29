import { createHash, randomBytes } from 'node:crypto';
import { type Channel, ChannelClosed } from '@conduit/protocol/network/channel';
import {
  type CloudCaller,
  createCloudCaller,
  requestAdmission,
  signChallenge,
} from '@conduit/protocol/network/cloud-caller';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import type { DeviceKeys } from '@conduit/protocol/network/identity';
import { relayFrame, relayTopics } from '@conduit/protocol/network/relay';
import { openFrame } from '@conduit/protocol/network/seal';
import { webOpener } from '@conduit/protocol/network/signed-encrypted';
import { MAIL_LIFETIME_MS } from '@conduit/protocol/network/tasks';
import {
  createConnectionKey,
  signRegistration,
  verifyAccessSnapshot,
  verifyDeviceCertificate,
} from '@conduit/protocol/network/verify';
import { exportJWK } from 'jose';
import { connectAsync, type MqttClient } from 'mqtt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestCloud, type TestCloud, type TestDevice, type TestPerson } from './test-cloud';

let cloud: TestCloud;
let ana: TestPerson;
let ben: TestPerson;
let laptop: TestDevice;
let engine: TestDevice;
let phone: TestDevice;
beforeEach(async () => {
  cloud = await createTestCloud();
  ana = cloud.person('Ana');
  ben = cloud.person('Ben');
  laptop = await cloud.device(ana.id, 'client', 'Laptop');
  engine = await cloud.device(ana.id, 'engine', 'Awby');
  phone = await cloud.device(ben.id, 'client', 'Phone');
});
afterEach(() => cloud.close());

const until = async (what: () => boolean) => {
  const end = performance.now() + 5000;
  while (!what()) {
    if (performance.now() > end) throw new Error(`Waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
const refused = (error: string) => ({ ok: false, error });
const anyone = () => createCloudCaller({ origin: cloud.origin, token: async () => null });
async function as(device: { keys: DeviceKeys }): Promise<CloudCaller> {
  const admission = await requestAdmission(anyone(), cloud.origin, device.keys);
  if (!admission.ok) throw new ChannelClosed(admission.error);
  return createCloudCaller({ origin: cloud.origin, token: async () => admission.value.token });
}
async function newKeys() {
  const make = (name: 'ECDSA' | 'ECDH') =>
    crypto.subtle.generateKey(
      { name, namedCurve: 'P-256' },
      true,
      name === 'ECDSA' ? ['sign', 'verify'] : ['deriveBits'],
    );
  const [sign, encrypt] = await Promise.all([make('ECDSA'), make('ECDH')]);
  const jwk = async (key: CryptoKey) => {
    const { x = '', y = '' } = await exportJWK(key);
    return { kty: 'EC', crv: 'P-256', x, y } as const;
  };
  const keys = { sign: await jwk(sign.publicKey), encrypt: await jwk(encrypt.publicKey) };
  const proof = await signRegistration(
    { signKey: sign.privateKey, encrypt: keys.encrypt },
    cloud.origin,
    cloud.clock(),
  );
  return { ...keys, proof, name: 'Server', system: 'linux' as const, version: '1' };
}
const share = (more: object = {}) => ({
  network: ana.network,
  to: ben.id,
  on: { kind: 'session', machine: engine.id, session: 'abc' } as const,
  level: 'view' as const,
  agentsToo: false,
  by: ana.id,
  ...more,
});
const session = (name: string) => ({
  session: name,
  title: name,
  space: null,
  harness: 'claude',
  state: 'idle' as const,
  openedBy: null,
  controller: null,
  lastActivity: 1,
});
const beat = (...names: string[]) => ({
  machine: { name: 'Awby', form: 'full' as const, version: '1', remoteAccess: true, agents: [] },
  report: crypto.randomUUID(),
  last: true,
  sessions: names.map(session),
  connections: [],
});

describe('proofs and tokens', () => {
  it('takes a challenge once, in time, for its own use', async () => {
    const proof = await signChallenge(anyone(), cloud.origin, laptop.keys, 'admission');
    if (!proof.ok) throw new Error(proof.error);
    const body = { proof: proof.value };
    const wrongUse = { params: { id: laptop.id }, body };
    const renew = await signChallenge(anyone(), cloud.origin, laptop.keys, 'certificate');
    expect(await anyone().call('POST devices/:id/certificate', wrongUse)).toEqual(
      refused('invalid'),
    );
    expect((await anyone().call('POST admissions', { body })).ok).toBe(true);
    expect(await anyone().call('POST admissions', { body })).toEqual(refused('expired'));
    expect(
      await anyone().call('POST challenges', { body: { device: crypto.randomUUID() } }),
    ).toEqual(refused('no_access'));
    if (!renew.ok) throw new Error(renew.error);
    cloud.advance(61_000);
    expect(
      await anyone().call('POST devices/:id/certificate', {
        params: { id: laptop.id },
        body: { proof: renew.value },
      }),
    ).toEqual(refused('expired'));
  });

  it('ends a token after five minutes and at once when its device is revoked', async () => {
    const [first, second] = [await as(laptop), await as(engine)];
    cloud.revoke(engine.id);
    expect(await second.call('GET directory')).toEqual(refused('signed_out'));
    expect((await first.call('GET directory')).ok).toBe(true);
    cloud.advance(300_001);
    expect(await first.call('GET directory')).toEqual(refused('signed_out'));
    await expect(as(engine)).rejects.toMatchObject({ code: 'no_access' });
  });

  it('gives the last certificate issued, however old, and never makes one for a reader', async () => {
    const reader = await as(laptop);
    const first = await cloud.certificate(engine.id);
    cloud.advance(25 * 3_600_000);
    const later = await as(laptop);
    const ask = async (caller: CloudCaller) => {
      const answer = await caller.call('GET peers/:id', { params: { id: engine.id } });
      return answer.ok && answer.value;
    };
    expect(await ask(later)).toMatchObject({ certificate: first, revoked: false });
    expect(await ask(reader)).toBe(false);
    cloud.revoke(engine.id);
    expect(await ask(later)).toMatchObject({ certificate: first, revoked: true });
  });

  it('refuses a known signing key that comes with another encryption key', async () => {
    const cookieless = await as(laptop);
    const { proof: _, ...first } = await newKeys();
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const { x = '', y = '' } = await exportJWK(pair.publicKey);
    const sign = { kty: 'EC', crv: 'P-256', x, y } as const;
    const register = async (encrypt: typeof first.encrypt) => {
      const keys = { signKey: pair.privateKey, encrypt };
      const proof = await signRegistration(keys, cloud.origin, cloud.clock());
      return cookieless.call('POST devices', { body: { ...first, sign, encrypt, proof } });
    };
    expect((await register(first.encrypt)).ok).toBe(true);
    expect((await register(first.encrypt)).ok).toBe(true);
    expect(await register((await newKeys()).encrypt)).toEqual(refused('conflict'));
  });

  it('renews a certificate that verifies', async () => {
    const proof = await signChallenge(anyone(), cloud.origin, engine.keys, 'certificate');
    if (!proof.ok) throw new Error(proof.error);
    const answer = await anyone().call('POST devices/:id/certificate', {
      params: { id: engine.id },
      body: { proof: proof.value },
    });
    if (!answer.ok) throw new Error(answer.error);
    const expected = { issuer: cloud.origin, now: Date.now(), skew: 0, device: engine.id };
    expect(
      await verifyDeviceCertificate(answer.value.certificate, cloud.cloudKeys, expected),
    ).toMatchObject({ ok: true, value: { person: ana.id, kind: 'engine' } });
  });
});

describe('who may call what', () => {
  it('keeps engines off clients’ routes and clients off engines’', async () => {
    const [client, host] = [await as(laptop), await as(engine)];
    expect(await host.call('GET grants')).toEqual(refused('no_access'));
    expect(await client.call('POST heartbeat', { body: beat() })).toEqual(refused('no_access'));
    expect(await anyone().call('GET directory')).toEqual(refused('signed_out'));
  });

  it('holds 125 spaces of one person in a network', async () => {
    const mine = await as(laptop);
    const create = (name: string) =>
      mine.call('POST spaces', { body: { network: ana.network, name } });
    for (let n = 0; n < 125; n++) expect((await create(`s${n}`)).ok).toBe(true);
    expect(await create('One more')).toEqual(refused('limit'));
  });

  it('takes a browser’s cookie, but changes nothing for another site', async () => {
    const cookie = cloud.signIn(ana.id);
    const patch = (origin?: string) =>
      fetch(`${cloud.origin}/v2/preferences`, {
        method: 'PATCH',
        headers: { cookie, ...(origin ? { origin } : {}) },
        body: '{"showHiddenFolders":true}',
      }).then((response) => response.json());
    expect(await patch()).toEqual(refused('no_access'));
    expect(await patch('https://evil.test')).toEqual(refused('no_access'));
    expect(await patch(cloud.origin)).toMatchObject({ ok: true });
  });

  it('answers a stranger the same about a machine that is on, off or not there', async () => {
    const host = cloud.connect(engine);
    await until(() => host.state() === 'online');
    const client = await as(phone);
    const ask = (id: string) => client.call('GET peers/:id', { params: { id } });
    const other = await cloud.device(ana.id, 'engine');
    for (const id of [engine.id, other.id, crypto.randomUUID()])
      expect(await ask(id)).toEqual(refused('no_access'));
  });

  it('makes a grant only for the machine’s owner, to a member of the network', async () => {
    const body = share();
    const { by: _, ...asked } = body;
    const [mine, theirs] = [await as(laptop), await as(phone)];
    expect(await mine.call('PUT grants', { body: asked })).toEqual(refused('no_access'));
    expect(() => cloud.setGrants([body])).toThrow('no_access');
    cloud.addMember(ana.network, ben.id);
    expect(await theirs.call('PUT grants', { body: { ...asked, to: ana.id } })).toEqual(
      refused('no_access'),
    );
    const site = await mine.call('POST spaces', { body: { network: ana.network, name: 'Site' } });
    if (!site.ok) throw new Error(site.error);
    const on = { kind: 'space', id: site.value.id } as const;
    for (const more of [{ on, level: 'control' }, { level: 'control-start' }] as const)
      expect(await mine.call('PUT grants', { body: { ...asked, ...more } })).toEqual(
        refused('no_access'),
      );
    expect((await mine.call('PUT grants', { body: { ...asked, on } })).ok).toBe(true);
    expect((await mine.call('PUT grants', { body: asked })).ok).toBe(true);
    expect((await theirs.call('GET peers/:id', { params: { id: engine.id } })).ok).toBe(true);
  });
});

describe('joining', () => {
  it('connects an engine by its code, once, and gives it a working key', async () => {
    const request = await newKeys();
    const asked = await anyone().call('POST join', { body: { ...request, form: 'lite' } });
    if (!asked.ok) throw new Error(asked.error);
    const { code, secret } = asked.value;
    const poll = () => anyone().call('POST join/poll', { body: { secret } });
    expect(await poll()).toEqual({ ok: true, value: { state: 'waiting' } });
    const client = await as(laptop);
    expect(await client.call('GET join/:code', { params: { code } })).toMatchObject({
      ok: true,
      value: { name: 'Server', from: { address: '127.0.0.1', same: true } },
    });
    const connect = () => client.call('POST join/:code/connect', { params: { code }, body: {} });
    const joined = await connect();
    expect(joined.ok).toBe(true);
    expect(await connect()).toEqual(refused('conflict'));
    expect(await poll()).toMatchObject({ ok: true, value: { state: 'connected' } });
  });

  it('refuses a key without its proof, and an engine that belongs to someone else', async () => {
    const [request, stranger] = [await newKeys(), await newKeys()];
    const join = (body: typeof request) =>
      anyone().call('POST join', { body: { ...body, form: 'full' } });
    expect(await join({ ...request, proof: stranger.proof })).toEqual(refused('no_access'));
    const [first, second] = [await join(request), await join(request)];
    if (!first.ok || !second.ok) throw new Error('Expected two codes');
    const connect = async (device: TestDevice, code: string) =>
      (await as(device)).call('POST join/:code/connect', { params: { code }, body: {} });
    expect((await connect(laptop, first.value.code)).ok).toBe(true);
    expect(await connect(phone, second.value.code)).toEqual(refused('no_access'));
    const { secret } = second.value;
    expect(await anyone().call('POST join/poll', { body: { secret } })).toEqual({
      ok: true,
      value: { state: 'owned', owner: 'Ana' },
    });
  });

  it('gives Desktop its certificates only for the right verifier and code', async () => {
    const verifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
    const client = await as(laptop);
    async function approved() {
      const body = { codeChallenge, client: await newKeys(), engine: null };
      const started = await anyone().call('POST desktop/start', { body });
      if (!started.ok) throw new Error(started.error);
      const { id } = started.value;
      const answer = await client.call('POST desktop/:id/approve', { params: { id }, body: {} });
      if (!answer.ok) throw new Error(answer.error);
      return { id, code: answer.value.code };
    }
    const finish = (body: { id: string; code: string; verifier: string }) =>
      anyone().call('POST desktop/finish', { body });
    const wrong = randomBytes(32).toString('base64url');
    expect(await finish({ ...(await approved()), verifier: wrong })).toEqual(refused('no_access'));
    const right = { ...(await approved()), verifier };
    const result = await finish(right);
    expect(result).toMatchObject({ ok: true, value: { engine: null } });
    expect(await finish(right)).toEqual(result);
    expect(await finish({ ...right, verifier: wrong })).toEqual(refused('no_access'));
  });
});

describe('directory and access', () => {
  it.each(['Member', 'Guest'] as const)(
    'shows only the share to a %s, with a locked name only when the role can see all people',
    async (role) => {
      const host = await as(engine);
      await host.call('POST heartbeat', { body: beat('abc', 'secret') });
      cloud.addMember(ana.network, ben.id);
      cloud.setGrants([share()]);
      const owner = await as(laptop);
      const params = { id: ana.network };
      const roles = await owner.call('GET networks/:id/roles', { params });
      if (!roles.ok) throw new Error(roles.error);
      const chosen = roles.value.find(({ name }) => name === role);
      if (!chosen) throw new Error(`Missing role ${role}`);
      expect(
        await owner.call('PATCH networks/:id/people/:person', {
          params: { ...params, person: ben.id },
          body: { role: chosen.id },
        }),
      ).toEqual({ ok: true, value: {} });
      expect(
        await owner.call('POST networks/:id/machines', {
          params,
          body: { machines: [engine.id] },
        }),
      ).toEqual({ ok: true, value: {} });
      await cloud.device(ana.id, 'engine', 'Unlisted');
      const view = await (await as(phone)).call('GET directory');
      if (!view.ok) throw new Error(view.error);
      expect(view.value.sessions.map((s) => [s.session, s.access])).toEqual([['abc', 'view']]);
      expect(view.value.machines).toEqual(
        role === 'Member' ? [{ id: engine.id, owner: ana.id, name: 'Awby', access: 'locked' }] : [],
      );
      const own = await owner.call('GET directory');
      expect(own.ok && own.value.sessions).toHaveLength(2);
    },
  );

  it('counts a machine as offline 45 seconds after its last report, and says so', async () => {
    const client = cloud.connect(laptop);
    const events: NetworkEvent[] = [];
    client.onEvent((event) => events.push(event));
    await until(() => client.state() === 'online');
    await (await as(engine)).call('POST heartbeat', { body: beat() });
    await until(() => events.some((e) => e.t === 'presence' && e.online));
    cloud.advance(45_001);
    await until(() => events.some((e) => e.t === 'presence' && !e.online));
  });

  it('signs a snapshot with what concerns that engine, and the revoked devices', async () => {
    cloud.addMember(ana.network, ben.id);
    const other = await cloud.device(ana.id, 'engine');
    const elsewhere = { kind: 'machine', id: other.id };
    cloud.setGrants([share(), share({ on: elsewhere, level: 'control-start' })]);
    cloud.revoke(phone.id);
    const answer = await (await as(engine)).call('POST heartbeat', { body: beat('abc') });
    if (!answer.ok) throw new Error(answer.error);
    const expected = { issuer: cloud.origin, engine: engine.id };
    const snapshot = await verifyAccessSnapshot(answer.value.snapshot, cloud.cloudKeys, expected);
    if (!snapshot.ok) throw new Error(snapshot.error);
    expect(snapshot.value.grants.map((g) => g.on)).toEqual([share().on]);
    expect(snapshot.value.revokedDevices).toEqual([phone.id]);
    expect(snapshot.value.ownDevices.sort()).toEqual([laptop.id, engine.id, other.id].sort());
  });

  it('forgets first pages after a minute', async () => {
    const host = await as(engine);
    const body = { ...beat('abc'), report: crypto.randomUUID() };
    expect((await host.call('POST heartbeat', { body: { ...body, last: false } })).ok).toBe(true);
    cloud.advance(60_000);
    expect((await host.call('POST heartbeat', { body })).ok).toBe(true);
  });

  it('refuses a report the Cloud refuses, and keeps only what it keeps', async () => {
    const host = await as(engine);
    const send = async (more: object) => {
      const answer = await host.call('POST heartbeat', { body: { ...beat('abc'), ...more } });
      return answer.ok || answer.error;
    };
    expect(await send({ sessions: [session('abc'), session('abc')] })).toBe('invalid');
    const report = crypto.randomUUID();
    const names = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => session(`s${from + i}`));
    expect(await send({ report, last: false, sessions: names(0, 500) })).toBe(true);
    expect(await send({ report, last: false, sessions: names(500, 1000) })).toBe(true);
    expect(await send({ report, sessions: names(1000, 1001) })).toBe('limit');
    const link = (to: string) => ({
      kind: 'leads' as const,
      from: { machine: engine.id, session: 'abc' },
      to: { machine: engine.id, session: to },
      state: 'active' as const,
      lastActivity: 1,
    });
    const guests = [{ ...session('abc'), controller: ben.id }, session('b')];
    const shown = async () => {
      expect(await send({ sessions: guests, connections: [link('b'), link('gone')] })).toBe(true);
      const directory = await (await as(laptop)).call('GET directory');
      if (!directory.ok) throw new Error(directory.error);
      const { sessions, connections } = directory.value;
      return [sessions.find((s) => s.session === 'abc')?.controller, connections.length];
    };
    expect(await shown()).toEqual([null, 1]);
    cloud.addMember(ana.network, ben.id);
    cloud.setGrants([share({ level: 'control' })]);
    expect(await shown()).toEqual([ben.id, 1]);
  });

  it('adopts a space by name once', async () => {
    const host = await as(engine);
    const first = await host.call('POST spaces/adopt', { body: { name: 'Site' } });
    expect(await host.call('POST spaces/adopt', { body: { name: 'Site' } })).toEqual(first);
  });
});

describe('the relay', () => {
  it('tells a sender about a machine that goes away, and keeps the sender’s link', async () => {
    const [client, host] = [cloud.connect(laptop), cloud.connect(engine)];
    const other = await cloud.device(ana.id, 'engine');
    const second = cloud.connect(other);
    const channels: Channel[] = [];
    host.accept((_from, channel) => channel.onMessage(() => {}));
    second.accept((_from, channel) => channel.onMessage(() => {}));
    await until(() => [client, host, second].every((peer) => peer.state() === 'online'));
    for (const id of [engine.id, other.id]) {
      const channel = await client.open(id, 'terminal', 'abc');
      await channel.send('hello');
      channels.push(channel);
    }
    const ended = new Promise((resolve) => channels[0].onClose(resolve));
    cloud.goOffline(engine.id);
    expect(await ended).toBe('machine_offline');
    await channels[1].send('still here');
    expect(client.state()).toBe('online');
  });

  describe('with a device that writes its own packets', () => {
    async function socket(device: TestDevice, epoch: string = crypto.randomUUID()) {
      const admission = await requestAdmission(anyone(), cloud.origin, device.keys);
      if (!admission.ok) throw new Error(admission.error);
      const key = await createConnectionKey();
      const proof = await key.record(
        cloud.origin,
        device.id,
        epoch,
        admission.value.expiresAt,
        device.keys.signKey,
      );
      const client = await connectAsync(`${cloud.origin.replace('http', 'ws')}/v2/relay`, {
        protocolVersion: 4,
        clientId: device.id,
        username: `${proof}:${epoch}`,
        password: admission.value.token,
        reconnectPeriod: 0,
      });
      sockets.push(client);
      const inbox: unknown[] = [];
      client.on('message', (_topic, payload) => inbox.push(JSON.parse(payload.toString())));
      let closed = false;
      client.on('close', () => {
        closed = true;
      });
      const publish = (topic: string, body: unknown) =>
        client.publishAsync(topic, JSON.stringify(body), { qos: 1 }).catch(() => {});
      const { token } = admission.value;
      return {
        client,
        epoch,
        inbox,
        publish,
        token,
        proof,
        decrypt: key.decrypt,
        isClosed: () => closed,
      };
    }
    const sockets: MqttClient[] = [];
    afterEach(() => Promise.all(sockets.splice(0).map((client) => client.endAsync(true))));
    const ciphertext = `e30..${'A'.repeat(16)}.AAAA.${'A'.repeat(22)}`;
    const inboxOf = (device: TestDevice) => relayTopics.inbox(device.id);

    it('seals the real opening frame to the socket key and never to the offline mail key', async () => {
      const peer = cloud.connect(laptop);
      const target = await socket(engine);
      await target.client.subscribeAsync(inboxOf(engine), { qos: 1 });
      await until(() => peer.state() === 'online');
      await peer.open(engine.id, 'terminal', 'abc');
      await until(() => target.inbox.length > 0);
      const frame = relayFrame.parse(target.inbox[0]);
      const expected = {
        from: laptop.id,
        to: engine.id,
        epoch: target.epoch,
        now: Date.now(),
        certificate: async () =>
          verifyDeviceCertificate(await cloud.certificate(laptop.id), cloud.cloudKeys, {
            issuer: cloud.origin,
            device: laptop.id,
            now: Date.now(),
            skew: 0,
          }),
      };
      expect(await openFrame(frame.ciphertext, expected, webOpener(target.decrypt))).toMatchObject({
        ok: true,
        value: { payload: { t: 'open' } },
      });
      expect(
        (await openFrame(frame.ciphertext, expected, webOpener(engine.keys.decryptKey))).ok,
      ).toBe(false);
    });
    it('delivers to the connection a frame names, and to no other', async () => {
      const [from, to] = [await socket(laptop), await socket(engine)];
      await from.client.subscribeAsync(inboxOf(laptop), { qos: 1 });
      await to.client.subscribeAsync(inboxOf(engine), { qos: 1 });
      const frame = { from: laptop.id, epoch: to.epoch, ciphertext };
      await from.publish(inboxOf(engine), frame);
      await until(() => to.inbox.length === 1);
      expect(to.inbox).toEqual([frame]);
      const old = crypto.randomUUID();
      await from.publish(inboxOf(engine), { ...frame, epoch: old });
      await until(() => from.inbox.length === 1);
      expect(from.inbox).toEqual([{ refused: 'stale', to: engine.id, epoch: old }]);
      expect(to.inbox).toHaveLength(1);
      expect(from.isClosed()).toBe(false);
    });

    it('hangs up on a frame in another’s name, one too large, and a topic that isn’t its own', async () => {
      const to = await socket(engine);
      await to.client.subscribeAsync(inboxOf(engine), { qos: 1 });
      const frame = { from: laptop.id, epoch: to.epoch, ciphertext };
      const large = `e30..${'A'.repeat(16)}.${'A'.repeat(985_000)}.${'A'.repeat(22)}`;
      const wrong: [string, unknown][] = [
        [inboxOf(engine), { ...frame, from: phone.id }],
        [inboxOf(engine), { ...frame, ciphertext: large }],
        [inboxOf(engine), { ...frame, extra: 1 }],
        [relayTopics.notices(engine.id), { t: 'signed-out' }],
      ];
      for (const [topic, body] of wrong) {
        const from = await socket(laptop);
        void from.publish(topic, body);
        await until(from.isClosed);
      }
      // The limit is on the whole packet, not only on what is sealed in it.
      const padded = await socket(laptop);
      const packet = JSON.stringify(frame).padEnd(960 * 1024 + 1);
      padded.client.publishAsync(inboxOf(engine), packet, { qos: 1 }).catch(() => {});
      await until(padded.isClosed);
      expect(to.inbox).toEqual([]);
    });

    it('renews with a device’s own token only', async () => {
      const [mine, other] = [await socket(laptop), await socket(engine)];
      await mine.publish(relayTopics.admission(laptop.id), {
        token: mine.token,
        proof: mine.proof,
      });
      expect(mine.isClosed()).toBe(false);
      let taken = false;
      mine.client
        .publishAsync(
          relayTopics.admission(laptop.id),
          JSON.stringify({ token: other.token, proof: mine.proof }),
          {
            qos: 1,
          },
        )
        .then(
          () => {
            taken = true;
          },
          () => {},
        );
      await until(mine.isClosed);
      expect(taken).toBe(false);
    });

    it('lets a device read its own topics only', async () => {
      const from = await socket(laptop);
      for (const topic of [inboxOf(engine), relayTopics.admission(laptop.id), 'v2/#'])
        await expect(from.client.subscribeAsync(topic, { qos: 1 })).rejects.toThrow();
    });

    it('takes a connection’s id once', async () => {
      const first = await socket(laptop);
      await first.client.endAsync(true);
      await expect(socket(laptop, first.epoch)).rejects.toThrow();
      await socket(laptop);
    });

    it('carries an agent’s frames only where the grant includes agents', async () => {
      cloud.addMember(ana.network, ben.id);
      const theirs = await cloud.device(ben.id, 'engine');
      const [from, to] = [await socket(theirs), await socket(engine)];
      await from.client.subscribeAsync(inboxOf(theirs), { qos: 1 });
      await to.client.subscribeAsync(inboxOf(engine), { qos: 1 });
      const frame = { from: theirs.id, epoch: to.epoch, ciphertext };
      cloud.setGrants([share()]);
      await from.publish(inboxOf(engine), frame);
      await until(() => from.inbox.length === 1);
      expect(from.inbox).toEqual([{ refused: 'no_access', to: engine.id, epoch: to.epoch }]);
      cloud.setGrants([share({ agentsToo: true })]);
      await from.publish(inboxOf(engine), frame);
      await until(() => to.inbox.length === 1);
    });
  });

  it('closes a socket whose admission ended without a renewal', async () => {
    const client = cloud.connect(laptop);
    await until(() => client.state() === 'online');
    cloud.advance(300_001);
    await until(() => client.state() !== 'online');
    await until(() => client.state() === 'online');
  });
});

describe('mail', () => {
  async function engines() {
    const other = await cloud.device(ana.id, 'engine');
    const certificate = await cloud.certificate(other.id);
    const keySerial = JSON.parse(
      Buffer.from(certificate.split('.')[1], 'base64url').toString(),
    ).serial;
    const mail = (more: object = {}) => ({
      id: crypto.randomUUID(),
      to: other.id,
      keySerial,
      expiresAt: cloud.clock() + 60_000,
      sealed: 'header..0123456789abcdef.ciphertext.0123456789abcdefghijkl',
      ...more,
    });
    return { from: await as(engine), to: await as(other), other, mail };
  }

  it('returns waiting mail when the old key serial is no longer known', async () => {
    const { other, mail } = await engines();
    await cloud.renewCertificate(other.id);
    cloud.advance(MAIL_LIFETIME_MS - 30_000);
    await cloud.renewCertificate(engine.id);
    await cloud.renewCertificate(other.id);
    const from = await as(engine);
    const item = mail();
    expect((await from.call('POST mail', { body: item })).ok).toBe(true);
    cloud.advance(30_000);
    expect(await from.call('GET mail/returned')).toEqual({
      ok: true,
      value: [{ id: item.id, to: other.id, why: 'key_changed' }],
    });
  });

  it('holds mail until it is acknowledged', async () => {
    const { from, to, other, mail } = await engines();
    const item = mail();
    expect(await from.call('POST mail', { body: item })).toEqual({ ok: true, value: {} });
    expect(await to.call('GET mail')).toEqual({ ok: true, value: [{ ...item, from: engine.id }] });
    const ack = { body: { ids: [item.id] } };
    expect(await from.call('POST mail/ack', ack)).toEqual({ ok: true, value: { removed: 0 } });
    expect(await to.call('POST mail/ack', ack)).toEqual({ ok: true, value: { removed: 1 } });
    expect(await to.call('GET mail')).toEqual({ ok: true, value: [] });
    expect(await from.call('GET mail/returned')).toEqual({
      ok: true,
      value: [{ id: item.id, to: other.id, why: 'delivered' }],
    });
    const late = { body: { ids: [], refused: [item.id] } };
    expect(await to.call('POST mail/ack', late)).toEqual({ ok: true, value: { removed: 0 } });
    expect(await from.call('POST mail/ack', ack)).toEqual({ ok: true, value: { removed: 1 } });
    expect(await from.call('GET mail/returned')).toEqual({ ok: true, value: [] });
  });

  it('refuses a letter that is not sealed', async () => {
    const { from, mail } = await engines();
    const post = await from.call('POST mail', { body: mail({ sealed: 'What it says' }) });
    expect(post).toEqual(refused('invalid'));
  });

  it('keeps a refusal, pages like the Cloud and holds 250 of one sender', async () => {
    const { from, to, mail } = await engines();
    const post = async (more?: object) => {
      const item = mail(more);
      expect((await from.call('POST mail', { body: item })).ok).toBe(true);
      return item;
    };
    const after = async (id: string) => {
      const answer = await to.call('GET mail/after/:id', { params: { id } });
      return answer.ok ? answer.value.map((item) => item.id) : answer.error;
    };
    const sealed = `x..0123456789abcdef.${'x'.repeat(2.5 * 1024 * 1024)}.0123456789abcdefghijkl`;
    const [first, second, third] = [await post({ sealed }), await post({ sealed }), await post()];
    const page = await to.call('GET mail');
    expect(page.ok && page.value.map((item) => item.id)).toEqual([first.id]);
    expect(await after(first.id)).toEqual([second.id, third.id]);
    expect(await after(crypto.randomUUID())).toBe('not_found');
    await to.call('POST mail/ack', { body: { ids: [], refused: [third.id] } });
    expect((await from.call('POST mail', { body: third })).ok).toBe(true);
    expect(await after(second.id)).toEqual([]);
    for (let n = 3; n < 250; n++) await post();
    expect(await from.call('POST mail', { body: mail() })).toEqual(refused('mailbox_full'));
  });

  it('refuses an unknown key, a stranger and a full mailbox, and returns what ends', async () => {
    const { from, mail } = await engines();
    const post = (more?: object) => from.call('POST mail', { body: mail(more) });
    expect(await post({ keySerial: crypto.randomUUID() })).toEqual(refused('stale'));
    const theirs = await cloud.device(ben.id, 'engine');
    expect(await post({ to: theirs.id })).toEqual(refused('no_access'));
    const sealed = `x..0123456789abcdef.${'x'.repeat(3 * 1024 * 1024 - 43)}.0123456789abcdefghijkl`;
    for (let n = 0; n < 21; n++) expect((await post({ sealed })).ok).toBe(true);
    expect(await post({ sealed })).toEqual(refused('mailbox_full'));
    cloud.advance(60_001);
    const back = await from.call('GET mail/returned');
    expect(back.ok && back.value.map((item) => item.why)).toEqual(Array(21).fill('expired'));
  });
});

it('fails a route on request, and only that one', async () => {
  cloud.fail('GET keys', 'cloud_unreachable');
  expect(await anyone().call('GET keys')).toEqual(refused('cloud_unreachable'));
  expect((await anyone().call('GET health')).ok).toBe(true);
  cloud.fail('GET keys', null);
  expect((await anyone().call('GET keys')).ok).toBe(true);
});
it('retries space ids and includes owned spaces before a first agent starts', async () => {
  cloud.addMember(ana.network, ben.id);
  const call = await as(laptop);
  const body = { id: crypto.randomUUID(), name: 'First', network: ana.network };
  const first = await call.call('POST spaces', { body });
  expect(first.ok && first.value.id).toBe(body.id);
  expect(await call.call('POST spaces', { body })).toEqual(first);
  expect(await (await as(phone)).call('POST spaces', { body })).toEqual(refused('conflict'));
  cloud.setSpaces([{ ...body, owner: ana.id, people: [ben.id], sessions: [] }]);
  const answer = await (await as(engine)).call('POST heartbeat', { body: beat('abc') });
  if (!answer.ok) throw Error(answer.error);
  const result = await verifyAccessSnapshot(answer.value.snapshot, cloud.cloudKeys, {
    issuer: cloud.origin,
    engine: engine.id,
  });
  expect(result.ok && result.value.spaces).toContainEqual({
    id: body.id,
    people: expect.arrayContaining([ana.id, ben.id]),
    sessions: [],
  });
});

it('notifies engines of directory changes with and without access changes', async () => {
  const peer = cloud.connect(engine);
  const events: NetworkEvent[] = [];
  peer.onEvent((event) => events.push(event));
  await until(() => peer.state() === 'online');
  await (await as(engine)).call('POST heartbeat', { body: beat('abc') });
  await until(() => events.some((e) => e.t === 'directory'));
  events.length = 0;
  cloud.addMember(ana.network, ben.id);
  await until(
    () => events.some((e) => e.t === 'directory') && events.some((e) => e.t === 'access'),
  );
});

it('fits complete owned spaces within the snapshot limit and keeps assigned sessions first', async () => {
  const people = Array.from({ length: 950 }, () => crypto.randomUUID());
  const many = Array.from({ length: 100 }, () => ({
    id: crypto.randomUUID(),
    owner: ana.id,
    network: ana.network,
    name: 'Full',
    people,
    sessions: [],
  }));
  const assigned = crypto.randomUUID();
  cloud.setSpaces([
    ...many,
    {
      id: assigned,
      owner: ana.id,
      network: ana.network,
      name: 'Active',
      people: [],
      sessions: [{ machine: engine.id, session: 'abc' }],
    },
  ]);
  const answer = await (await as(engine)).call('POST heartbeat', { body: beat('abc') });
  if (!answer.ok) throw Error(answer.error);
  const read = await verifyAccessSnapshot(answer.value.snapshot, cloud.cloudKeys, {
    issuer: cloud.origin,
    engine: engine.id,
  });
  if (!read.ok) throw Error(read.error);
  expect(read.value.spaces[0]).toMatchObject({ id: assigned, sessions: ['abc'] });
  expect(read.value.spaces.length).toBeLessThan(many.length);
  expect(read.value.spaces[1].people).toHaveLength(951);
});

it('opens an empty Library only for a signed-in member of its network', async () => {
  const id = ana.network;
  const me = await as(laptop);
  expect(await anyone().library(id, 'GET current')).toEqual(refused('signed_out'));
  expect(await (await as(phone)).library(id, 'GET current')).toEqual(refused('no_access'));
  expect(await me.library(id, 'GET current')).toEqual({ ok: true, value: null });
  expect(await me.library(id, 'GET collections')).toEqual({ ok: true, value: [] });
  expect(await me.library(id, 'GET changes')).toEqual({ ok: true, value: [] });
  expect(await me.library(id, 'GET history', { query: {} })).toEqual({ ok: true, value: [] });
  expect(await me.library(id, 'GET applied')).toEqual({ ok: true, value: [] });
  expect(await me.library(id, 'GET friction', { query: {} })).toEqual({
    ok: true,
    value: { entries: [], more: false },
  });
  const host = await as(engine);
  expect(await host.library(id, 'GET current')).toEqual({ ok: true, value: null });
  expect(await host.library(id, 'GET friction', { query: {} })).toEqual(refused('no_access'));
  expect(await host.library(id, 'GET friction', { query: { session: 'abc' } })).toEqual({
    ok: true,
    value: { entries: [], more: false },
  });
  expect(await me.library(id, 'GET versions/:n/tree', { params: { n: '9' } })).toEqual(
    refused('not_found'),
  );
});

it('lists a stable role for each shared membership and keeps other networks private', async () => {
  cloud.addMember(ana.network, ben.id);
  const caller = await as(laptop);
  const roles = await caller.call('GET networks/:id/roles', { params: { id: ana.network } });
  if (!roles.ok) throw Error(roles.error);
  const directory = await caller.call('GET directory');
  if (!directory.ok) throw Error(directory.error);
  for (const [person, name] of [
    [ana, 'Owner'],
    [ben, 'Member'],
  ] as const) {
    const role = roles.value.find((r) => r.name === name);
    expect(directory.value.people.find((p) => p.id === person.id)?.roles).toEqual([
      { network: ana.network, role: role?.id },
    ]);
  }
  expect(await caller.call('GET networks/:id/roles', { params: { id: ben.network } })).toEqual(
    refused('no_access'),
  );
});

it('retires a deleted space id after ninety days', async () => {
  const body = { id: crypto.randomUUID(), network: ana.network, name: 'Retry' };
  const call = await as(laptop);
  expect((await call.call('POST spaces', { body })).ok).toBe(true);
  cloud.setSpaces([]);
  expect(await call.call('POST spaces', { body })).toEqual(refused('not_found'));
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(Date.now() + 90 * 86400000);
    cloud.advance(0);
    expect((await (await as(laptop)).call('POST spaces', { body })).ok).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
it('repeats a join for its member and checks role revisions', async () => {
  const owner = await as(laptop),
    member = await as(phone);
  const token = cloud.invite(ana);
  const join = (who: CloudCaller) =>
    who.call('POST invites/:token/answer', { params: { token }, body: { accept: true } });
  const joined = await join(member);
  expect(joined).toEqual({ ok: true, value: { network: ana.network, waiting: false } });
  expect(await join(member)).toEqual(joined);
  expect(await join(owner)).toEqual(refused('expired'));
  const roles = await owner.call('GET networks/:id/roles', { params: { id: ana.network } });
  const guest = roles.ok && roles.value.find((r) => r.name === 'Guest');
  if (!guest) throw Error('Missing guest role');
  const change = (revision?: number) =>
    owner.call('PATCH networks/:id/people/:person', {
      params: { id: ana.network, person: ben.id },
      body: { role: guest.id, revision },
    });
  expect(await change(guest.revision + 1)).toEqual(refused('conflict'));
  expect((await change(guest.revision)).ok).toBe(true);
  expect((await change()).ok).toBe(true);
  const directory = await member.call('GET directory');
  expect(directory.ok && directory.value.people.find((p) => p.id === ben.id)?.roles).toContainEqual(
    { network: ana.network, role: guest.id },
  );
});

it('removes just the engine making the logout request', async () => {
  const host = await as(engine),
    client = await as(laptop);
  expect(await client.call('DELETE engine')).toEqual(refused('no_access'));
  expect((await host.call('DELETE engine')).ok).toBe(true);
  expect((await host.call('GET directory')).ok).toBe(false);
  expect((await client.call('GET directory')).ok).toBe(true);
});

it('lets the owner of a space rename it', async () => {
  const call = await as(laptop);
  const made = await call.call('POST spaces', { body: { network: ana.network, name: 'Site' } });
  if (!made.ok) throw new Error(made.error);
  expect(
    await call.call('PATCH spaces/:id', { params: { id: made.value.id }, body: { name: 'Shop' } }),
  ).toMatchObject({ ok: true, value: { id: made.value.id, name: 'Shop' } });
  expect(await call.call('DELETE spaces/:id', { params: { id: made.value.id } })).toMatchObject({
    ok: true,
  });
  expect(await call.call('GET directory')).toMatchObject({ value: { spaces: [] } });
});

it('lists a machine’s facts for its owner and whoever has a grant on the whole machine', async () => {
  cloud.addMember(ana.network, ben.id);
  const [mine, theirs] = [await as(laptop), await as(phone)];
  const facts = {
    id: engine.id,
    added: expect.any(Number),
    icon: null,
    capacity: null,
    load: null,
  };
  expect(await mine.call('GET machines')).toEqual({ ok: true, value: { machines: [facts] } });
  cloud.setGrants([share()]);
  expect(await theirs.call('GET machines')).toEqual({ ok: true, value: { machines: [] } });
  cloud.setGrants([share({ on: { kind: 'machine', id: engine.id }, level: 'control-start' })]);
  expect(await theirs.call('GET machines')).toEqual({ ok: true, value: { machines: [facts] } });

  const icon = { params: { id: engine.id }, body: { icon: 'rocket' as const } };
  expect(await theirs.call('PUT machines/:id/icon', icon)).toEqual(refused('no_access'));
  expect((await mine.call('PUT machines/:id/icon', icon)).ok).toBe(true);
  expect(await theirs.call('GET machines')).toMatchObject({
    value: { machines: [{ icon: 'rocket' }] },
  });
  cloud.revoke(engine.id);
  expect(await mine.call('PUT machines/:id/icon', icon)).toEqual(refused('no_access'));
});

it('asks a machine for its load only while somebody looks, and serves it for 20 seconds', async () => {
  const events: NetworkEvent[] = [];
  const peer = cloud.connect(engine);
  peer.onEvent((event) => events.push(event));
  await until(() => peer.state() === 'online');
  const [client, host] = [await as(laptop), await as(engine)];
  const load = {
    processor: 38,
    processorRecent: 21,
    memoryUsed: 14,
    memoryTotal: 32,
    starting: 1,
  };
  const served = async () => {
    const answer = await client.call('GET machines');
    if (!answer.ok) throw new Error(answer.error);
    return answer.value.machines[0].load;
  };
  const asked = () => events.filter((event) => event.t === 'load-wanted').length;
  const report = () => host.call('POST engine-load', { body: load });
  expect(await client.call('POST engine-load', { body: load })).toEqual(refused('no_access'));
  expect(await report()).toEqual({ ok: true, value: { wanted: false } });
  await host.call('POST heartbeat', { body: beat() });
  expect(await served()).toEqual(load);
  await until(() => asked() === 1);
  expect(await report()).toEqual({ ok: true, value: { wanted: true } });
  cloud.advance(15_000);
  expect(await report()).toEqual({ ok: true, value: { wanted: false } });
  cloud.advance(20_001);
  expect(await served()).toBeNull();
  await until(() => asked() === 2);
  await served();
  await report();
  await host.call('POST heartbeat', {
    body: { ...beat(), machine: { ...beat().machine, remoteAccess: false } },
  });
  expect(await served()).toBeNull();
  expect(await report()).toEqual({ ok: true, value: { wanted: false } });
});

it('can act as a Cloud from before these routes', async () => {
  cloud.fail('GET machines', 'invalid');
  expect(await (await as(laptop)).call('GET machines')).toEqual(refused('invalid'));
});
