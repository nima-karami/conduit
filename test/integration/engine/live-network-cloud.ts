import { once } from 'node:events';
import { createServer } from 'node:net';
import { join } from 'node:path';
import {
  type CloudCaller,
  createCloudCaller,
  requestAdmission,
} from '@conduit/protocol/network/cloud-caller';
import { connectNetworkPeer } from '@conduit/protocol/network/connect-peer';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { signRegistration, verifyDeviceCertificate } from '@conduit/protocol/network/verify';
import { expect, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { createLibraryModule } from '../../../apps/cloud/library/module';
import { startCloud } from '../../../apps/cloud/main';
import { createDesktopKeys } from '../../../apps/desktop/main/network/desktop-keys';
import { startTestProvider } from '../../../packages/test-support/network/test-provider';
import { testTempDir } from '../../helpers/temp-roots';
import { type NetworkEngine, soon } from './network-engine';

export function unwrap<T>(answer: NetworkResult<T>): T {
  if (!answer.ok) throw Error(answer.error);
  return answer.value;
}

function cookie(response: Response, name: string) {
  const entry = response.headers.getSetCookie().find((s) => s.startsWith(`${name}=`));
  if (!entry) throw Error(`No ${name} cookie`);
  return entry.split(';', 1)[0];
}

async function localPort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  if (!address || typeof address === 'string') throw Error('No loopback port');
  await new Promise<void>((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

export async function enrollEngine(engine: NetworkEngine, origin: string, api: CloudCaller) {
  const { result } = z
    .object({
      result: z.object({ ok: z.literal(true), value: z.object({ code: z.string() }) }),
    })
    .parse(await engine.call('network.join', { origin }));
  const { machine } = unwrap(
    await api.call('POST join/:code/connect', {
      params: { code: result.value.code },
      body: {},
    }),
  );
  await vi.waitFor(async () => {
    const directory = unwrap(await api.call('GET directory'));
    expect(directory.machines).toContainEqual(
      expect.objectContaining({ id: machine, online: true }),
    );
  }, soon);
  return machine;
}

export async function startLiveNetworkCloud({
  modules = [],
}: Pick<Parameters<typeof startCloud>[0], 'modules'> = {}) {
  const port = await localPort();
  const origin = `http://127.0.0.1:${port}`;
  const data = testTempDir('conduit-live-network-');
  const provider = await startTestProvider();
  onTestFinished(() => provider.close());
  let elapsed = 0;
  const clock = () => Date.now() + elapsed;
  const cloud = await startCloud({
    data,
    port,
    origin,
    clock,
    providers: { github: { issuer: provider.issuer, clientId: 'client', clientSecret: 'secret' } },
    modules: [createLibraryModule, ...modules],
  });
  const clients: (() => Promise<void>)[] = [];
  let stopped: Promise<void> | undefined;
  function stopCloud() {
    cloud.app.server.closeAllConnections();
    if (!stopped) stopped = cloud.close();
    return stopped;
  }
  onTestFinished(async () => {
    await Promise.all([stopCloud(), ...clients.reverse().map((close) => close())]);
  }, 35_000);
  const beforeClose = (close: () => Promise<void>) => clients.push(close);

  const publicCloud = createCloudCaller({ origin, token: async () => null });
  async function user(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    provider.addUser({ id: email, email, name, verified: true });
    const start = await fetch(`${origin}/v2/auth/github/start?return=/`, { redirect: 'manual' });
    const auth = new URL(start.headers.get('location') ?? '', origin);
    if (auth.origin !== provider.issuer) throw Error('Unexpected provider redirect');
    const approved = await fetch(auth, { redirect: 'manual' });
    const callback = new URL(approved.headers.get('location') ?? '', origin);
    if (callback.origin !== origin) throw Error('Unexpected sign-in return');
    const finished = await fetch(callback, {
      redirect: 'manual',
      headers: { cookie: cookie(start, '__Host-state') },
    });
    const authCookie = cookie(finished, '__Host-session');
    const response = await fetch(`${origin}/v2/account`, { headers: { cookie: authCookie } });
    const account = z
      .object({
        ok: z.literal(true),
        value: z.object({ id: z.uuid(), owned: z.array(z.object({ id: z.uuid() })).min(1) }),
      })
      .parse(await response.json()).value;
    const { id } = account;

    const store = createDesktopKeys({ storage: null, file: join(data, 'unused') });
    const pair = await store.create('client');
    const proof = await signRegistration(pair, origin, clock());
    const enrolled = await fetch(`${origin}/v2/devices`, {
      method: 'POST',
      headers: { cookie: authCookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        sign: pair.sign,
        encrypt: pair.encrypt,
        name,
        version: '1',
        system: null,
        proof,
      }),
    });
    const { certificate } = z
      .object({
        ok: z.literal(true),
        value: z.object({ certificate: z.string() }),
      })
      .parse(await enrolled.json()).value;
    const trust = async () => unwrap(await publicCloud.call('GET keys'));
    const device = unwrap(
      await verifyDeviceCertificate(certificate, await trust(), {
        issuer: origin,
        person: id,
        now: clock(),
        skew: 0,
      }),
    );
    const keys = await store.adopt(device.sub, pair);
    let admission = unwrap(await requestAdmission(publicCloud, origin, keys));
    const api = createCloudCaller({
      origin,
      token: async () => {
        if (admission.expiresAt <= clock())
          admission = unwrap(await requestAdmission(publicCloud, origin, keys));
        return admission.token;
      },
    });
    return {
      id,
      email,
      device: keys.id,
      network: account.owned[0].id,
      api,
      cookie: authCookie,
      connect() {
        const peer = connectNetworkPeer({
          origin,
          keys,
          certificate: async () => certificate,
          cloudKeys: trust,
        });
        beforeClose(() => peer.close());
        return peer;
      },
    };
  }
  return {
    origin,
    data,
    cloud,
    stopCloud,
    user,
    beforeClose,
    clock,
    advance(ms: number) {
      elapsed += ms;
    },
  };
}
