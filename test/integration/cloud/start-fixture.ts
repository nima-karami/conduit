import { generateKeyPairSync } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Role } from '@conduit/protocol/network/access';
import { publicJwk } from '@conduit/protocol/network/identity';
import {
  createConnectionKey,
  signEngineRemoval,
  signRegistration,
} from '@conduit/protocol/network/verify';
import { createPerson } from '../../../apps/cloud/identity/accounts';
import { createDevices, createSigner } from '../../../apps/cloud/identity/devices';
import { hash, secret } from '../../../apps/cloud/identity/sessions';
import { startCloud } from '../../../apps/cloud/main';

type CloudOptions = Partial<Parameters<typeof startCloud>[0]>;

/** `closeLater` gets the way to close it before the Cloud starts, so a failed start leaves nothing. */
export async function startFixture(
  options: CloudOptions = {},
  closeLater?: (close: () => Promise<void>) => void,
) {
  const data = await mkdtemp(join(tmpdir(), 'cloud-test-')),
    origin = 'https://cloud.test';
  // A timeout can skip the caller's cleanup. Only remove this fixture's own directory.
  const cleanup = () => rmSync(data, { recursive: true, force: true });
  process.once('exit', cleanup);
  let stop: (() => Promise<void>) | undefined;
  let closing: Promise<void> | undefined;
  async function dispose() {
    try {
      await stop?.();
    } finally {
      await rm(data, { recursive: true, force: true });
      process.off('exit', cleanup);
    }
  }
  const close = () => (closing ??= dispose());
  closeLater?.(close);
  let now = Date.now();
  const cloud = await startCloud({
    origin,
    data,
    providers: {},
    clock: () => now,
    port: 0,
    ...options,
  });
  stop = cloud.close;
  const { ctx } = cloud,
    { db } = ctx;
  const devices = createDevices(ctx, origin, await createSigner(data));
  function client(token: string) {
    return async (key: string, body?: unknown) => {
      const [method, path] = key.split(' ');
      const response = await cloud.app.inject({
        url: `/v2/${path}`,
        method: method as 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
        headers: {
          host: 'cloud.test',
          authorization: `Bearer ${token}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        payload: JSON.stringify(body),
      });
      return response.json();
    };
  }
  function admit(id: string, device: string) {
    const token = secret();
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?,0,NULL)').run(
      hash(token),
      id,
      device,
      now + 30 * 86400000,
    );
    return token;
  }
  const signers = new Map<string, CryptoKey>();
  async function addDevice(person: string, name: string, engine = true) {
    const key = () =>
      generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const encrypt = publicJwk.parse(key());
    const details = {
      name,
      system: 'linux',
      version: '1',
      sign: publicJwk.parse({ kty: 'EC', crv: 'P-256', x, y }),
      encrypt,
      proof: await signRegistration({ signKey: pair.privateKey, encrypt }, origin, now),
      ...(engine ? { form: 'lite' } : {}),
    };
    const { machine, certificate } = (
      await devices.prepareEnrollment(
        person,
        details as Parameters<typeof devices.prepareEnrollment>[1],
      )
    )();
    signers.set(machine, pair.privateKey);
    const token = admit(person, machine);
    return {
      machine,
      certificate,
      token,
      call: client(token),
      async reenroll() {
        const save = await devices.prepareEnrollment(person, {
          ...details,
          proof: await signRegistration({ signKey: pair.privateKey, encrypt }, origin, now),
        } as Parameters<typeof devices.prepareEnrollment>[1]);
        return save().machine;
      },
    };
  }
  async function user(name: string) {
    const email = `${name.toLowerCase()}@example.org`;
    const id = createPerson(ctx, { name, email });
    const computer = await addDevice(id, `${name} laptop`),
      browser = await addDevice(id, name, false);
    return {
      id,
      email,
      ...browser,
      device: browser.machine,
      machine: computer.machine,
      engine: computer.call,
      computer,
    };
  }
  const a = await user('Alice'),
    b = await user('Bob'),
    c = await user('Chris');
  const network = String(db.prepare('SELECT id FROM networks WHERE owner=?').get(a.id)?.id);
  const net = `networks/${network}`;
  async function link(name: string, email: string | null = null, shares: unknown[] = []) {
    const role = (await a.call(`GET ${net}/roles`)).value.find((r: Role) => r.name === name);
    const { value } = await a.call(`POST ${net}/invites`, { email, role: role.id, shares });
    return { token: value.url.split('/').pop(), invite: value.invite };
  }
  async function invite(who: typeof a, role: string) {
    const { token } = await link(role);
    const result = await who.call(`POST invites/${token}/answer`, { accept: true });
    if (!result.ok) throw Error(result.error);
  }
  return {
    ...cloud,
    a,
    b,
    c,
    network,
    net,
    invite,
    link,
    origin,
    data,
    addDevice,
    signRemoval(device: string, target = origin) {
      const key = signers.get(device);
      if (!key) throw Error('No test device');
      return signEngineRemoval(target, device, key);
    },
    async connection(id: string, epoch: string) {
      const sign = signers.get(id);
      if (!sign) throw Error('No test device');
      const live = await createConnectionKey();
      return () => live.record(origin, id, epoch, now + 300000, sign);
    },
    admit,
    elapse(ms: number) {
      now += ms;
    },
    advance(ms: number) {
      now += ms;
      cloud.tick();
    },
    close,
  };
}
