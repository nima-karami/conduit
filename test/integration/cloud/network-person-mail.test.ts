import { randomUUID } from 'node:crypto';
import { MAILBOX_LETTERS } from '@conduit/protocol/network/tasks';
import { decodeJwt } from 'jose';
import { expect, it } from 'vitest';
import { createFixture } from './network-fixture';

it('admits client mail only to reachable engines, and purges it with the device', async () => {
  const f = await createFixture();
  const to = f.a.machine;
  const keySerial = String(decodeJwt(f.a.computer.certificate).serial);
  const packet = (recipient = to) => ({
    id: randomUUID(),
    to: recipient,
    keySerial,
    expiresAt: f.ctx.clock() + 60_000,
    sealed: 'header..0123456789abcdef.ciphertext.0123456789abcdefghijkl',
  });
  expect(await f.b.call('POST mail', packet())).toMatchObject({ ok: false, error: 'no_access' });
  expect(await f.a.call('POST mail', packet(f.a.device))).toMatchObject({
    ok: false,
    error: 'no_access',
  });
  const envelopes = [packet(), packet()];
  expect(await f.a.call('POST mail/batch', { batch: envelopes[1].id, envelopes })).toMatchObject({
    ok: true,
  });
  expect(await f.a.call('GET mail')).toMatchObject({ ok: false, error: 'no_access' });
  expect(await f.a.engine('GET mail')).toMatchObject({
    ok: true,
    value: envelopes.map((item) => ({ ...item, from: f.a.device })),
  });
  expect(await f.a.engine('POST mail/ack', { ids: [], refused: [envelopes[0].id] })).toMatchObject({
    ok: true,
  });
  expect(await f.a.call('GET mail/returned')).toMatchObject({
    ok: true,
    value: expect.arrayContaining(envelopes.map((item) => ({ id: item.id, to, why: 'refused' }))),
  });
  expect(await f.a.call('POST mail/ack', { ids: envelopes.map((item) => item.id) })).toMatchObject({
    ok: true,
  });
  expect(await f.a.call('GET mail/returned')).toMatchObject({ ok: true, value: [] });
  expect(await f.a.call('POST mail', packet())).toMatchObject({ ok: true });
  f.ctx.db.prepare('UPDATE devices SET revoked=1 WHERE id=?').run(f.a.device);
  expect(await f.a.engine('GET mail')).toMatchObject({ ok: true, value: [] });
  expect(await f.a.call('POST mail', packet())).toMatchObject({ ok: false, error: 'signed_out' });
});

it('shares a recipient mailbox quota across the same person’s sending devices', async () => {
  const f = await createFixture();
  const sender = await f.addDevice(f.a.id, 'Another client', false);
  const to = f.a.machine;
  const keySerial = String(decodeJwt(f.a.computer.certificate).serial);
  const packet = () => ({
    id: randomUUID(),
    to,
    keySerial,
    expiresAt: f.ctx.clock() + 60_000,
    sealed: 'header..0123456789abcdef.ciphertext.0123456789abcdefghijkl',
  });
  for (let held = 0; held < MAILBOX_LETTERS.sender; held += 20) {
    const envelopes = Array.from({ length: Math.min(20, MAILBOX_LETTERS.sender - held) }, packet);
    expect(
      await f.a.call('POST mail/batch', { batch: envelopes[envelopes.length - 1].id, envelopes }),
    ).toMatchObject({ ok: true });
  }
  expect(await sender.call('POST mail', packet())).toMatchObject({
    ok: false,
    error: 'mailbox_full',
  });
});
