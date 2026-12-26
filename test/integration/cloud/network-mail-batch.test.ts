import { randomUUID } from 'node:crypto';
import type { MailBatch } from '@conduit/protocol/network/mail-batch';
import { MAILBOX_LETTERS } from '@conduit/protocol/network/tasks';
import { decodeJwt } from 'jose';
import { expect, it, onTestFinished } from 'vitest';
import { startTwoEngines } from '../../../packages/test-support/network/two-engines';
import { createFixture } from './network-fixture';

async function setup(kind: 'real' | 'test') {
  if (kind === 'real') {
    const fixture = await createFixture();
    onTestFinished(() => fixture.close());
    const receiver = await fixture.addDevice(fixture.a.id, 'Receiver');
    return {
      batch: (body: MailBatch) => fixture.a.engine('POST mail/batch', body),
      letters: async () => (await receiver.call('GET mail')).value,
      returned: async () => (await fixture.a.engine('GET mail/returned')).value,
      read: (ids: string[], refused?: string[]) => receiver.call('POST mail/ack', { ids, refused }),
      done: (ids: string[]) => fixture.a.engine('POST mail/ack', { ids }),
      to: receiver.machine,
      keySerial: String(decodeJwt(receiver.certificate).serial),
      now: fixture.ctx.clock(),
    };
  }
  const { cloud, engines, close } = await startTwoEngines();
  onTestFinished(close);
  const [from, to] = engines;
  return {
    batch: (body: MailBatch) => from.api.call('POST mail/batch', { body }),
    letters: async () => {
      const result = await to.api.call('GET mail');
      if (!result.ok) throw Error(result.error);
      return result.value;
    },
    returned: async () => {
      const result = await from.api.call('GET mail/returned');
      if (!result.ok) throw Error(result.error);
      return result.value;
    },
    read: (ids: string[], refused?: string[]) =>
      to.api.call('POST mail/ack', { body: { ids, refused } }),
    done: (ids: string[]) => from.api.call('POST mail/ack', { body: { ids } }),
    to: to.device.id,
    keySerial: String(decodeJwt(await cloud.certificate(to.device.id)).serial),
    now: cloud.clock(),
  };
}
type Fixture = Awaited<ReturnType<typeof setup>>;
function batchFor(f: Fixture, count: number): MailBatch {
  const envelopes = Array.from({ length: count }, () => ({
    id: randomUUID(),
    to: f.to,
    keySerial: f.keySerial,
    expiresAt: f.now + 60_000,
    sealed: 'header..0123456789abcdef.ciphertext.0123456789abcdefghijkl',
  }));
  return { batch: envelopes[envelopes.length - 1].id, envelopes };
}

it.each(['real', 'test'] as const)(
  '%s Cloud admits a whole attachment batch and returns it when a part is refused',
  async (kind) => {
    const f = await setup(kind);
    const body = batchFor(f, 3);
    const ids = body.envelopes.map((item) => item.id);
    expect(await f.batch(body)).toMatchObject({ ok: true });
    const retry = {
      ...body,
      envelopes: body.envelopes.map((item) => ({
        ...item,
        sealed: item.sealed.replace('ciphertext', 'differentciphertext'),
      })),
    };
    expect(await f.batch(retry)).toMatchObject({ ok: true });
    expect(await f.letters()).toMatchObject(body.envelopes);
    expect(await f.read([ids[0]])).toMatchObject({ ok: true });
    expect(await f.returned()).toEqual([]);
    expect(await f.read([], [ids[1]])).toMatchObject({ ok: true });
    expect(await f.letters()).toEqual([]);
    expect(await f.returned()).toEqual(
      expect.arrayContaining(ids.map((id) => ({ id, to: f.to, why: 'refused' }))),
    );
    expect(await f.done(ids)).toMatchObject({ ok: true });
    expect(await f.batch(body)).toMatchObject({ ok: true });
    expect(await f.letters()).toEqual([]);
    expect(await f.returned()).toEqual([]);
  },
);

it.each(['real', 'test'] as const)(
  '%s Cloud rolls back the whole batch when the sender has room for only its first part',
  async (kind) => {
    const f = await setup(kind);
    let held = MAILBOX_LETTERS.sender - 1;
    while (held > 0) {
      const count = Math.min(20, held);
      expect(await f.batch(batchFor(f, count))).toMatchObject({ ok: true });
      held -= count;
    }
    const before = await f.letters();
    expect(before).toHaveLength(MAILBOX_LETTERS.sender - 1);
    expect(await f.batch(batchFor(f, 2))).toMatchObject({ ok: false, error: 'mailbox_full' });
    expect(await f.letters()).toEqual(before);
  },
);

it.each(['real', 'test'] as const)(
  '%s Cloud holds delivered receipts until the entire batch is acknowledged',
  async (kind) => {
    const f = await setup(kind);
    const body = batchFor(f, 3);
    const ids = body.envelopes.map(({ id }) => id);
    expect(await f.batch(body)).toMatchObject({ ok: true });
    expect(await f.read(ids.slice(0, 2))).toMatchObject({ ok: true });
    expect(await f.returned()).toEqual([]);
    expect(await f.read(ids.slice(2))).toMatchObject({ ok: true });
    expect(await f.returned()).toEqual(
      expect.arrayContaining(ids.map((id) => ({ id, to: f.to, why: 'delivered' }))),
    );
    expect(await f.letters()).toEqual([]);
  },
);
