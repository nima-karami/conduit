import { expect, it } from 'vitest';
import { importWireKey } from '../public-key';
import { CLOCK_SKEW_MS } from './channel';
import { ADMISSION_LIFETIME_MS, publicJwk } from './identity';
import { openFrame, sealFrame } from './seal';
import { createConnectionKey, verifyConnectionKey } from './verify';

it('binds a non-exportable live key to the signed device, origin, epoch and expiry', async () => {
  const origin = 'https://cloud.test',
    device = crypto.randomUUID(),
    epoch = crypto.randomUUID(),
    now = Date.now();
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ]);
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const sign = publicJwk.parse({ kty: 'EC', crv: 'P-256', x, y });
  const offline = await createConnectionKey();
  const identity = { sub: device, sign, encrypt: offline.encrypt };
  const live = await createConnectionKey(),
    other = await createConnectionKey();
  expect(live.decrypt.extractable).toBe(false);
  expect(other.encrypt).not.toEqual(live.encrypt);
  const record = await live.record(origin, device, epoch, now + 300000, pair.privateKey);
  const expected = { origin, epoch, now };
  const verified = await verifyConnectionKey(record, identity, expected);
  expect(verified).toMatchObject({ ok: true, value: { expiresAt: now + 300000 } });
  expect(
    await verifyConnectionKey(record, identity, { ...expected, epoch: crypto.randomUUID() }),
  ).toEqual({ ok: false, error: 'no_access' });
  expect(
    await verifyConnectionKey(record, identity, { ...expected, origin: 'https://other.test' }),
  ).toEqual({ ok: false, error: 'no_access' });
  expect(
    await verifyConnectionKey(record, { ...identity, sub: crypto.randomUUID() }, expected),
  ).toEqual({ ok: false, error: 'no_access' });
  expect(await verifyConnectionKey(record, { ...identity, sign: other.encrypt }, expected)).toEqual(
    { ok: false, error: 'no_access' },
  );
  expect(await verifyConnectionKey(record, identity, { ...expected, now: now + 300000 })).toEqual({
    ok: false,
    error: 'expired',
  });
  expect(
    await verifyConnectionKey(record, { ...identity, encrypt: live.encrypt }, expected),
  ).toEqual({ ok: false, error: 'no_access' });
  const latest = now + ADMISSION_LIFETIME_MS + CLOCK_SKEW_MS;
  const atLimit = await live.record(origin, device, epoch, latest, pair.privateKey);
  const beyond = await live.record(origin, device, epoch, latest + 1, pair.privateKey);
  expect(await verifyConnectionKey(atLimit, identity, expected)).toMatchObject({
    ok: true,
    value: { expiresAt: latest },
  });
  expect(await verifyConnectionKey(beyond, identity, expected)).toEqual({
    ok: false,
    error: 'expired',
  });
  const from = crypto.randomUUID();
  const cipher = await sealFrame(
    {
      from,
      to: device,
      epoch,
      senderEpoch: crypto.randomUUID(),
      sequence: 1,
      issuedAt: now,
      expiresAt: now + 30000,
    },
    'live',
    pair.privateKey,
    await importWireKey(live.encrypt, false),
  );
  const read = (key: CryptoKey) =>
    openFrame(
      cipher,
      {
        from,
        to: device,
        epoch,
        now,
        certificate: async () => ({
          ok: true,
          value: {
            ...identity,
            sub: from,
            kind: 'client',
            iss: origin,
            person: crypto.randomUUID(),
            iat: now,
            exp: now + 60000,
            serial: crypto.randomUUID(),
          },
        }),
      },
      key,
    );
  expect((await read(live.decrypt)).ok).toBe(true);
  expect((await read(other.decrypt)).ok).toBe(false);
  expect((await read(offline.decrypt)).ok).toBe(false);
});
