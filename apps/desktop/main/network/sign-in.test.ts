import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { createCloudCaller } from '@conduit/protocol/network/cloud-caller';
import {
  CERTIFICATE_TYPE,
  JOIN_LIFETIME_MS,
  type NewDeviceKeys,
} from '@conduit/protocol/network/identity';
import { signJws } from '@conduit/protocol/network/verify';
import type { LocalNetworkCalls } from '@conduit/workspace/contracts/local-network';
import { afterEach, expect, it, vi } from 'vitest';
import { createDesktopKeys, IdentityStorageUnavailable } from './desktop-keys';
import { parseProtocolLink } from './protocol-link';
import { createSignIn } from './sign-in';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
type Local = Extract<
  Awaited<ReturnType<LocalNetworkCalls['network.state']>>,
  { ok: true }
>['value'];
function setup(local?: Local) {
  const origin = 'http://127.0.0.1';
  const id = crypto.randomUUID();
  const keys = createDesktopKeys({ storage: null, file: 'unused' });
  const fetch = vi.fn(async (url: URL) =>
    Response.json(
      url.pathname.endsWith('/start')
        ? {
            ok: true,
            value: { id, url: `${origin}/desktop/${id}`, expiresAt: Date.now() + JOIN_LIFETIME_MS },
          }
        : { ok: false, error: 'no_access' },
    ),
  );
  vi.stubGlobal('fetch', fetch);
  const cloud = createCloudCaller({ origin, token: async () => null });
  const adopt = vi.fn();
  const leave = vi.fn(async () => ({ ok: true as const, value: undefined }));
  const open = vi.fn(async () => {});
  const session = createSignIn({
    origin,
    cloud,
    keys,
    open,
    version: '1',
    system: 'linux',
    engine: {
      'network.state': async () => ({
        ok: true,
        value: local ?? {
          state: 'connected',
          origin,
          machine: crypto.randomUUID(),
          person: crypto.randomUUID(),
        },
      }),
      'network.adopt': adopt,
      'network.leave': leave,
    },
  });
  return {
    session,
    id,
    keys,
    adopt,
    leave,
    fetch,
    open,
    link: `conduit://sign-in?id=${id}&code=ABC123`,
  };
}
it('a second conduit:// link does nothing, including while a finish is in flight', async () => {
  const { session, link, fetch, open } = setup();
  await session.start();
  expect(open).toHaveBeenCalledTimes(1);
  const first = session.link(link);
  expect(await session.link(link)).toBe(false);
  await expect(first).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('asks to be approved under the name of this computer, which the person knows', async () => {
  const { session, fetch } = setup();
  await session.start();
  const [, sent] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
  expect(JSON.parse(String(sent.body)).client.name).toBe(hostname());
});
it('cancel after closing the browser leaves nothing joined', async () => {
  const { session, keys, adopt, fetch, link } = setup();
  await session.start();
  expect(session.state()).toBe('waiting');
  await session.cancel();
  expect(await session.link(link)).toBe(false);
  expect(session.state()).toBe('signed-out');
  expect(await keys.load()).toBeNull();
  expect(adopt).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('signed out, no network request is made', async () => {
  const { session, fetch, link, leave } = setup();
  await session.restore();
  expect(await session.link(link)).toBe(false);
  await session.signOut();
  expect(session.state()).toBe('signed-out');
  expect(fetch).not.toHaveBeenCalled();
  expect(leave).not.toHaveBeenCalled();
});
it('expires after ten minutes and refuses stale codes', async () => {
  vi.useFakeTimers();
  const { session, fetch } = setup();
  await session.start();
  await vi.advanceTimersByTimeAsync(JOIN_LIFETIME_MS);
  expect(session.state()).toBe('signed-out');
  expect(await session.code('ABC123')).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('accepts only a single unambiguous hand-back on the expected authority', () => {
  const { link, id } = setup();
  expect(parseProtocolLink(link)).toEqual({ id, code: 'ABC123' });
  for (const invalid of [
    `${link}&code=x`,
    `${link}#x`,
    link.replace('sign-in', 'not-sign-in'),
    link.replace('sign-in', 'x@sign-in'),
    link.replace('sign-in', 'sign-in/x'),
    link.replace('conduit:', 'https:'),
  ])
    expect(parseProtocolLink(invalid)).toBeNull();
});
it.each([false, true, 'client key', 'engine key', 'other person'] as const)(
  'typed code adopts both certificates and sign-out removes this computer only by choice (%s)',
  async (remove) => {
    const origin = 'http://127.0.0.1';
    const create = () => createDesktopKeys({ storage: null, file: 'unused' });
    const issuer = await create().create('client');
    const machine = await create().create('client');
    const keys = create();
    const person = crypto.randomUUID();
    const machineId = crypto.randomUUID();
    const id = crypto.randomUUID();
    const kid = 'A'.repeat(43);
    async function certificate(
      kind: 'engine' | 'client',
      pair: Pick<NewDeviceKeys, 'sign' | 'encrypt'>,
    ) {
      const iat = Date.now();
      return signJws(
        {
          iss: origin,
          sub: kind === 'engine' ? machineId : crypto.randomUUID(),
          person,
          kind,
          iat,
          exp: iat + 60000,
          serial: crypto.randomUUID(),
          sign: pair.sign,
          encrypt: pair.encrypt,
        },
        CERTIFICATE_TYPE,
        issuer.signKey,
        kid,
      );
    }
    let registration: Pick<NewDeviceKeys, 'sign' | 'encrypt'>;
    let challenge: string;
    const answer = (value: unknown) => Response.json({ ok: true, value });
    const fetch = vi.fn(async (url: URL, opts: RequestInit) => {
      const body = JSON.parse(String(opts.body ?? '{}'));
      switch (url.pathname) {
        case '/v2/desktop/start':
          registration = body.client;
          challenge = body.codeChallenge;
          return answer({
            id,
            url: `${origin}/desktop/${id}`,
            expiresAt: Date.now() + JOIN_LIFETIME_MS,
          });
        case '/v2/keys':
          return answer({ keys: [{ ...issuer.sign, kid }] });
        case '/v2/desktop/finish':
          if (
            body.code !== 'ABC123' ||
            createHash('sha256').update(body.verifier).digest('base64url') !== challenge
          )
            throw Error();
          return answer({
            client: await certificate(
              'client',
              remove === 'client key' ? { ...registration, sign: issuer.sign } : registration,
            ),
            engine:
              remove === 'other person'
                ? null
                : await certificate(
                    'engine',
                    remove === 'engine key' ? { ...machine, sign: issuer.sign } : machine,
                  ),
          });
        case '/v2/account':
          return answer({
            id: person,
            name: 'Test',
            email: 'test@example.org',
            providers: [],
            passkeys: [],
            owned: [],
            devices: [
              {
                id: machineId,
                kind: 'engine',
                name: 'Test',
                system: 'linux',
                lastSeen: Date.now(),
                current: false,
              },
            ],
          });
        case `/v2/devices/${machineId}`:
        case '/v2/auth/sign-out':
          return answer({});
        default:
          throw Error();
      }
    });
    vi.stubGlobal('fetch', fetch);
    const cloud = createCloudCaller({ origin, token: async () => null });
    const adopt = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const leave = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const session = createSignIn({
      origin,
      cloud,
      keys,
      open: async () => {},
      system: 'linux',
      version: '1',
      engine: {
        'network.state': async () =>
          adopt.mock.calls.length
            ? { ok: true, value: { state: 'connected', machine: machineId, origin, person } }
            : remove === 'other person'
              ? {
                  ok: true,
                  value: {
                    state: 'connected',
                    machine: crypto.randomUUID(),
                    origin,
                    person: crypto.randomUUID(),
                  },
                }
              : {
                  ok: true,
                  value: {
                    state: 'signed_out',
                    engine: {
                      name: 'test',
                      form: 'full',
                      system: 'linux',
                      version: '1',
                      sign: machine.sign,
                      encrypt: machine.encrypt,
                      proof: await signJws({}, 'test', machine.signKey),
                    },
                  },
                },
        'network.adopt': adopt,
        'network.leave': leave,
      },
    });
    await session.start();
    if (typeof remove === 'string') {
      await expect(session.code('ABC123')).rejects.toThrow();
      expect(adopt).not.toHaveBeenCalled();
      expect(await keys.load()).toBeNull();
      expect(session.state()).toBe('signed-out');
      return;
    }
    expect(await session.code(' ABC123 ')).toBe(true);
    expect(adopt).toHaveBeenCalledTimes(1);
    expect(await keys.load()).not.toBeNull();
    expect(session.state()).toBe('signed-in');
    if (remove) await session.signOut(true);
    else await session.signOut();
    expect(leave).toHaveBeenCalledTimes(remove ? 1 : 0);
    expect(
      fetch.mock.calls.filter(
        ([url, options]) =>
          url.pathname === `/v2/devices/${machineId}` && options.method === 'DELETE',
      ),
    ).toHaveLength(remove ? 1 : 0);
    expect(await keys.load()).toBeNull();
  },
);

it('never opens a sign-in URL on a different origin', async () => {
  const { session, fetch, id, open } = setup();
  fetch.mockResolvedValueOnce(
    Response.json({
      ok: true,
      value: { id, url: 'https://other.example.org/', expiresAt: Date.now() + 60000 },
    }),
  );
  await expect(session.start()).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
  expect(session.state()).toBe('signed-out');
});
it.each<[string, Local]>([
  ['its removals', { state: 'refused', reason: 'removal_storage' }],
  ['its sign-in', { state: 'refused', reason: 'identity_storage' }],
  ['any key of its own', { state: 'signed_out' }],
])('says it can’t read, not that someone else has it, without %s', async (_, local) => {
  const { session, open } = setup(local);
  await expect(session.start()).rejects.toBeInstanceOf(IdentityStorageUnavailable);
  expect(open).not.toHaveBeenCalled();
  expect(session.state()).toBe('signed-out');
});
it.each<[string, Local, string]>([
  ['another person’s', { state: 'owned', owner: 'Sam' }, 'conflict'],
  [
    'another origin’s',
    { state: 'connected', origin: 'https://elsewhere.test', machine: 'm', person: 'p' },
    'conflict',
  ],
  ['another origin’s saved sign-in', { state: 'refused' }, 'conflict'],
  ['one whose sign-in ran out', { state: 'expired' }, 'invalid'],
  [
    'one still joining',
    { state: 'waiting', code: 'ABCD-EFGH', verifyUrl: 'http://127.0.0.1/join', expiresAt: 1 },
    'invalid',
  ],
])('refuses a computer that is %s with %s', async (_, local, code) => {
  const { session } = setup(local);
  await expect(session.start()).rejects.toMatchObject({ code });
});

it('a sign-in that is given up or fails leaves the key it could not read', async () => {
  for (const end of ['cancelled', 'failed'] as const) {
    const { session, keys, link, fetch } = setup();
    vi.spyOn(keys, 'load').mockRejectedValue(new IdentityStorageUnavailable());
    const clear = vi.spyOn(keys, 'clear');
    const discard = vi.spyOn(keys, 'discard');
    await session.start();
    expect(session.state()).toBe('waiting');
    if (end === 'failed') {
      // Not a wrong code, which may be typed again.
      fetch.mockImplementation(async () => Response.json({ ok: false, error: 'conflict' }));
      await expect(session.link(link)).rejects.toThrow();
    } else await session.cancel();
    expect(session.state()).toBe('signed-out');
    expect(discard).toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  }
});
it('signs out while the key cannot be read', async () => {
  const { session, keys } = setup();
  await keys.create('client');
  await keys.adopt(crypto.randomUUID());
  await session.restore();
  vi.spyOn(keys, 'load').mockRejectedValue(new IdentityStorageUnavailable());
  const clear = vi.spyOn(keys, 'clear');
  await session.signOut().catch(() => {});
  expect(session.state()).toBe('signed-out');
  expect(clear).toHaveBeenCalledOnce();
});
