import { randomUUID } from 'node:crypto';
import { readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { CLOCK_SKEW_MS } from '@conduit/protocol/network/channel';
import { cloudRoutes } from '@conduit/protocol/network/cloud-api';
import { CERTIFICATE_TYPE } from '@conduit/protocol/network/identity';
import { MAIL_LIFETIME_MS } from '@conduit/protocol/network/tasks';
import { decodeJwt } from 'jose';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSigner } from '../../../apps/cloud/identity/devices';
import { startCloud } from '../../../apps/cloud/main';
import { startMailSink } from '../../../packages/test-support/network/mail-sink';
import { createFixture } from './network-fixture';

let f: Awaited<ReturnType<typeof createFixture>>;
let sink: Awaited<ReturnType<typeof startMailSink>>;
beforeEach(async () => {
  sink = await startMailSink();
  f = await createFixture({ smtpUrl: sink.smtpUrl });
});
afterEach(async () => {
  await f.close();
  await sink.close();
});
const seal = (target: typeof f.a.computer) => ({
  id: randomUUID(),
  to: target.machine,
  keySerial: decodeJwt(target.certificate).serial,
  expiresAt: f.ctx.clock() + MAIL_LIFETIME_MS,
  sealed: 'header..0123456789abcdef.ciphertext.0123456789abcdefghijkl',
});
it('allows only the declared caller across the route table, rejects malformed bodies even for public routes', async () => {
  const { a } = f;
  for (const [path, route] of Object.entries(cloudRoutes)) {
    const url = path.replace(/:\w+/g, () => randomUUID());
    const body = path.startsWith('GET ') ? undefined : { unknown: true };
    if (route.by === 'anyone') {
      if (!path.startsWith('GET ')) expect((await a.engine(url, body)).error, path).toBe('invalid');
      continue;
    }
    const wrong = route.by === 'client' ? a.engine : a.call;
    if (route.by !== 'device') expect((await wrong(url, body)).error, path).toBe('no_access');
    const [method, target] = url.split(' ');
    const r = await f.app.inject({
      url: `/v2/${target}`,
      method: method as 'POST',
      headers: { host: 'cloud.test' },
    });
    expect(r.json().error, path).toBe('signed_out');
  }
});
it('survives restart before ack, deduplicates retries and never resurrects acknowledged mail', async () => {
  const { a, addDevice } = f;
  const receiver = await addDevice(a.id, 'Other');
  const message = seal(receiver);
  expect((await a.engine('POST mail', message)).ok).toBe(true);
  await a.engine('POST mail', message);
  const first = (await receiver.call('GET mail')).value;
  expect(first).toEqual([{ ...message, from: a.machine }]);
  await f.app.close();
  const server = await startCloud({
    data: f.data,
    origin: f.origin,
    port: 0,
    providers: {},
    clock: f.ctx.clock,
  });
  try {
    const call = async (token: string, method: 'GET' | 'POST', path: string, body?: unknown) =>
      (
        await server.app.inject({
          method,
          url: `/v2/${path}`,
          headers: {
            host: 'cloud.test',
            authorization: `Bearer ${token}`,
            ...(body ? { 'content-type': 'application/json' } : {}),
          },
          payload: JSON.stringify(body),
        })
      ).json();
    expect((await call(receiver.token, 'GET', 'mail')).value).toEqual(first);
    for (const token of [a.computer.token, receiver.token, receiver.token]) {
      const response = await call(token, 'POST', 'mail/ack', { ids: [message.id] });
      expect(response.value.removed).toBe(token === a.computer.token ? 0 : 1);
      if (token === receiver.token) break;
    }
    expect(
      (await call(receiver.token, 'POST', 'mail/ack', { ids: [message.id] })).value.removed,
    ).toBe(0);
    await call(a.computer.token, 'POST', 'mail', message);
    expect((await call(receiver.token, 'GET', 'mail')).value).toEqual([]);
  } finally {
    await server.close();
  }
});
it.each(['delivered', 'refused'] as const)(
  'tells only the sender that mail was %s, once and for good',
  async (why) => {
    const { a, c, addDevice, ctx } = f;
    const receiver = await addDevice(a.id, 'Other');
    const message = seal(receiver);
    const { id } = message;
    const notify = vi.spyOn(ctx, 'notify');
    await a.engine('POST mail', message);
    const outcomes = {
      delivered: { ids: [id] },
      refused: { ids: [], refused: [id] },
    };
    const acknowledge = async (call: typeof a.engine, body: object) =>
      (await call('POST mail/ack', body)).value.removed;
    for (const call of [a.engine, c.engine]) expect(await acknowledge(call, outcomes[why])).toBe(0);
    expect(await acknowledge(receiver.call, outcomes[why])).toBe(1);
    for (const body of Object.values(outcomes))
      expect(await acknowledge(receiver.call, body)).toBe(0);
    expect((await receiver.call('GET mail')).value).toEqual([]);
    expect((await receiver.call('GET mail/returned')).value).toEqual([]);
    expect((await a.engine('GET mail/returned')).value).toEqual([
      { id, to: receiver.machine, why },
    ]);
    expect(notify.mock.lastCall).toEqual([a.machine, { t: 'mail' }]);
    notify.mockClear();
    expect((await a.engine('POST mail', message)).ok).toBe(true);
    expect(notify.mock.calls).toEqual([[a.machine, { t: 'mail' }]]);
    expect((await receiver.call('GET mail')).value).toEqual([]);
    expect((await a.engine('GET mail/returned')).value).toMatchObject([{ id, why }]);
    expect(ctx.db.prepare('SELECT sealed,bytes FROM mail WHERE id=?').get(id)).toEqual({
      sealed: null,
      bytes: 0,
    });
    expect(await acknowledge(a.engine, { ids: [id] })).toBe(1);
    expect((await a.engine('GET mail/returned')).value).toEqual([]);
  },
);
it('keeps an outcome its sender has not seen until the mail would have expired, and counts it', async () => {
  const { a, addDevice, ctx } = f;
  const receiver = await addDevice(a.id, 'Other');
  const message = { ...seal(receiver), expiresAt: ctx.clock() + 60_000 };
  await a.engine('POST mail', message);
  await receiver.call('POST mail/ack', { ids: [message.id] });
  const add = ctx.db.prepare("INSERT INTO mail VALUES(?,?,?,'',?,0,NULL,'refused',?)");
  for (let i = 0; i < 249; i++)
    add.run(randomUUID(), a.machine, receiver.machine, message.expiresAt, ctx.clock());
  const next = seal(receiver);
  expect((await a.engine('POST mail', next)).error).toBe('mailbox_full');
  f.advance(59_000);
  f.tick();
  expect((await a.engine('GET mail/returned')).value).toHaveLength(250);
  f.advance(1000);
  f.tick();
  expect((await a.engine('GET mail/returned')).value).toEqual([]);
  expect((await a.engine('POST mail', next)).ok).toBe(true);
});
it('checks routes, cancels waiting mail on departure and returns it to the sender only', async () => {
  const { a, b, c, network, net, invite } = f;
  await invite(b, 'Member');
  const message = seal(a.computer);
  expect((await b.engine('POST mail', message)).error).toBe('no_access');
  await a.call('PUT grants', {
    network,
    on: { kind: 'machine', id: a.machine },
    to: b.id,
    level: 'control',
    agentsToo: true,
  });
  expect((await b.engine('POST mail', message)).ok).toBe(true);
  await b.call(`POST ${net}/leave`, {});
  expect((await a.engine('GET mail')).value).toEqual([]);
  expect((await b.engine('GET mail/returned')).value).toEqual([
    { id: message.id, to: a.machine, why: 'removed' },
  ]);
  expect((await c.engine('GET mail/returned')).value).toEqual([]);
  const ack = { ids: [message.id] };
  expect((await a.engine('POST mail/ack', ack)).value.removed).toBe(0);
  expect((await b.engine('POST mail/ack', ack)).value.removed).toBe(1);
  expect((await b.engine('GET mail/returned')).value).toEqual([]);
  expect((await b.engine('POST mail/ack', ack)).value.removed).toBe(0);
});
it('returns expired and stale-key mail and accepts the same id resealed for the new certificate', async () => {
  const { a, addDevice } = f;
  const receiver = await addDevice(a.id, 'Other');
  const message = seal(receiver);
  expect((await a.engine('POST mail', { ...message, keySerial: randomUUID() })).error).toBe(
    'stale',
  );
  expect((await a.engine('GET mail/returned')).value).toEqual([]);
  expect((await a.engine('POST mail', message)).ok).toBe(true);
  const signer = await createSigner(f.data);
  const claims = decodeJwt(receiver.certificate);
  const rotate = async (encrypt: unknown) => {
    const serial = randomUUID();
    const cert = await signer.sign(CERTIFICATE_TYPE, { ...claims, serial, encrypt });
    f.ctx.db.prepare('UPDATE devices SET certificate=? WHERE id=?').run(cert, receiver.machine);
    return serial;
  };
  const keySerial = await rotate(decodeJwt(a.computer.certificate).encrypt);

  expect((await receiver.call('GET mail')).value).toEqual([]);
  expect((await a.engine('GET mail/returned')).value[0].why).toBe('key_changed');
  await a.engine('POST mail', { ...message, keySerial, expiresAt: f.ctx.clock() + 1000 });
  expect((await receiver.call('GET mail')).value).toHaveLength(1);
  f.advance(1000);
  expect((await receiver.call('GET mail')).value).toEqual([]);
  expect((await a.engine('GET mail/returned')).value[0].why).toBe('expired');
});
it('refuses new mail beyond 64 MiB without losing accepted ciphertext', async () => {
  const { a, addDevice } = f;
  const receiver = await addDevice(a.id, 'Full');
  const message = seal(receiver);
  const sealed = message.sealed.replace('ciphertext', 'A'.repeat(3 * 1024 * 1024 - 100));
  for (let i = 0; i < 21; i++)
    expect((await a.engine('POST mail', { ...message, id: randomUUID(), sealed })).ok).toBe(true);
  expect((await a.engine('POST mail', { ...message, sealed })).error).toBe('mailbox_full');
  expect((await receiver.call('GET mail')).value).toHaveLength(1);
  expect(f.ctx.db.prepare("SELECT count(*) AS n FROM mail WHERE state='waiting'").get()?.n).toBe(
    21,
  );
}, 60000);
it('emails invitations through local SMTP and health reports readiness', async () => {
  await f.link('Guest', f.b.email);
  await vi.waitFor(() => expect(sink.messages()[0]).toContain('Conduit invitation'), {
    timeout: 3000,
  });
  expect((await f.a.call('GET health')).value).toEqual({ ok: true });
});
it('logs only structured fields when a request fails', async () => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    f.ctx.db.exec('DROP TABLE activity');
    const result = await f.a.call(`POST ${f.net}/roles`, {
      name: 'private-content',
      permissions: [],
      maxLevel: 'view',
    });
    expect(result.error).toBe('cloud_unreachable');
    expect(output).toHaveBeenCalled();
    expect(JSON.stringify(output.mock.calls)).not.toContain('private-content');
    expect(Object.keys(JSON.parse(output.mock.calls[0][0])).sort()).toEqual(['class', 'code']);
  } finally {
    output.mockRestore();
  }
});
it('does not block a sign-in when the SMTP service is down', async () => {
  const provider = await startTestProvider();
  const unavailable = await startMailSink();
  await unavailable.close();
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  const server = await startCloud({
    origin: 'https://localhost',
    port: 0,
    data: join(f.data, 'down'),
    smtpUrl: unavailable.smtpUrl,
    providers: { github: { clientId: 'test', clientSecret: 'secret', issuer: provider.issuer } },
  });
  try {
    provider.addUser({ id: 'a', name: 'Alice', email: 'alice@example.org' });
    const start = await server.app.inject({
      url: '/v2/auth/github/start',
      headers: { host: 'localhost', 'x-forwarded-for': '192.0.2.1' },
    });
    const reply = await fetch(String(start.headers.location), { redirect: 'manual' });
    const url = new URL(String(reply.headers.get('location')));
    const result = await server.app.inject({
      url: url.pathname + url.search,
      headers: {
        host: 'localhost',
        'x-forwarded-for': '192.0.2.1',
        cookie: `__Host-state=${start.cookies[0].value}`,
      },
    });
    expect(result.headers.location).toBe('/');
    expect(result.cookies[0].name).toBe('__Host-session');
    await vi.waitFor(() => expect(output).toHaveBeenCalled(), { timeout: 3000 });
    expect(JSON.stringify(output.mock.calls)).not.toContain('alice@example.org');
  } finally {
    await server.close();
    await provider.close();
    output.mockRestore();
  }
});

import { join } from 'node:path';
import { startTestProvider } from '../../../packages/test-support/network/test-provider';

it('keeps mail and recognizes earlier serials after renewal with the same encryption key', async () => {
  const receiver = await f.addDevice(f.a.id, 'Receiver');
  const post = () => f.a.engine('POST mail', seal(receiver));
  expect((await post()).ok).toBe(true);
  const signer = await createSigner(f.data);
  const certificate = await signer.sign(CERTIFICATE_TYPE, {
    ...decodeJwt(receiver.certificate),
    serial: randomUUID(),
  });
  f.ctx.db
    .prepare('UPDATE devices SET certificate=? WHERE id=?')
    .run(certificate, receiver.machine);
  expect((await receiver.call('GET mail')).value).toHaveLength(1);
  expect((await post()).ok).toBe(true);
  expect((await receiver.call('GET mail')).value).toHaveLength(2);
});
it('pauses delivery while remote access is off and rejects ids belonging to a different sender', async () => {
  const { a, addDevice } = f;
  const other = await addDevice(a.id, 'other');
  const receiver = await addDevice(a.id, 'receiver');
  const msg = seal(receiver);
  // The sender's clock may be ahead of the Cloud's by as much as clocks differ.
  const latest = msg.expiresAt + CLOCK_SKEW_MS;
  expect((await a.engine('POST mail', { ...msg, expiresAt: latest + 1 })).error).toBe('expired');
  expect((await a.engine('POST mail', { ...msg, expiresAt: latest })).ok).toBe(true);
  expect((await other.call('POST mail', msg)).error).toBe('conflict');
  const remote = (remoteAccess: boolean) =>
    receiver.call('POST heartbeat', {
      report: randomUUID(),
      last: true,
      sessions: [],
      connections: [],
      machine: { name: 'test', form: 'lite', agents: [], remoteAccess, version: '1' },
    });
  await remote(false);
  expect((await receiver.call('GET mail')).value).toEqual([]);
  expect((await a.engine('GET mail/returned')).value).toEqual([]);
  await remote(true);
  expect((await receiver.call('GET mail')).value).toHaveLength(1);
});
it('refuses the 1001st item and pages the queue by encoded bytes', async () => {
  const { a, ctx, addDevice } = f;
  const receiver = await addDevice(a.id, 'receiver');
  const msg = seal(receiver);
  const insert = ctx.db.prepare("INSERT INTO mail VALUES(?,?,?,?,?,?,?,'waiting',?)");
  const payload = msg.sealed.replace('ciphertext', 'A'.repeat(5000));
  const senders = [a.machine];
  for (const name of ['second', 'third', 'fourth'])
    senders.push((await addDevice(a.id, name)).machine);
  const fifth = await addDevice(a.id, 'fifth');
  for (let i = 0; i < 1000; i++)
    insert.run(
      randomUUID(),
      senders[i % 4],
      msg.to,
      String(msg.keySerial),
      msg.expiresAt,
      payload.length,
      payload,
      ctx.clock(),
    );
  expect((await fifth.call('POST mail', msg)).error).toBe('mailbox_full');
  const first = await receiver.call('GET mail');
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(4 * 1024 * 1024);
  await receiver.call('POST mail/ack', { ids: first.value.map((m: { id: string }) => m.id) });
  expect((await receiver.call('GET mail')).value.length + first.value.length).toBe(1000);
});
it('one machine fills at most a quarter of a mailbox, also with outcomes it never collects', async () => {
  const { a, ctx, addDevice } = f;
  const [receiver, other, elsewhere] = await Promise.all(
    ['receiver', 'other', 'elsewhere'].map((name) => addDevice(a.id, name)),
  );
  const msg = seal(receiver);
  const { sealed, keySerial, expiresAt } = msg;
  const insert = ctx.db.prepare('INSERT INTO mail VALUES(?,?,?,?,?,1,?,?,?)');
  const states = ['waiting', 'key_changed', 'delivered', 'refused'];
  for (let i = 0; i < 249; i++) {
    const values = [String(keySerial), expiresAt, sealed, states[i % 4], ctx.clock()] as const;
    insert.run(randomUUID(), a.machine, receiver.machine, ...values);
  }
  expect((await a.engine('POST mail', msg)).ok).toBe(true);
  expect((await a.engine('POST mail', msg)).ok).toBe(true);
  expect((await a.engine('POST mail', { ...msg, id: randomUUID() })).error).toBe('mailbox_full');
  expect((await other.call('POST mail', { ...msg, id: randomUUID() })).ok).toBe(true);
  expect((await a.engine('POST mail', seal(elsewhere))).ok).toBe(true);
});
it('goes on after a letter that stays, in the order in which they came', async () => {
  const { a, c, addDevice } = f;
  const receiver = await addDevice(a.id, 'receiver');
  const other = await addDevice(a.id, 'other');
  const post = async (to = receiver) => {
    const message = seal(to);
    expect((await a.engine('POST mail', message)).ok).toBe(true);
    return message;
  };
  const after = async (id: string) => {
    const answer = await receiver.call(`GET mail/after/${id}`);
    return answer.ok ? answer.value.map((m: { id: string }) => m.id) : answer.error;
  };
  const [first, second, third] = [await post(), await post(), await post()];
  expect(await after(first.id)).toEqual([second.id, third.id]);
  // Between two pages one arrives, one is sent again and one is over.
  const fourth = await post();
  await a.engine('POST mail', first);
  await receiver.call('POST mail/ack', { ids: [second.id] });
  expect(await after(first.id)).toEqual([third.id, fourth.id]);
  expect(await after(second.id)).toEqual([third.id, fourth.id]);
  expect(await after(fourth.id)).toEqual([]);
  // Nobody goes on after a letter of another mailbox, whatever waits in their own.
  const theirs = await post(other);
  const fifth = await post();
  expect(await after(fourth.id)).toEqual([fifth.id]);
  expect(await after(theirs.id)).toBe('not_found');
  expect(await after(randomUUID())).toBe('not_found');
  expect((await a.engine(`GET mail/after/${first.id}`)).error).toBe('not_found');
  expect((await c.engine(`GET mail/after/${first.id}`)).error).toBe('not_found');
});
it('removing a browser leaves both directions of engine mail intact', async () => {
  const { a, addDevice } = f;
  const peer = await addDevice(a.id, 'Other');
  expect((await a.engine('POST mail', seal(peer))).ok).toBe(true);
  expect((await peer.call('POST mail', seal(a.computer))).ok).toBe(true);
  expect((await a.call(`DELETE devices/${a.device}`, {})).ok).toBe(true);
  f.tick();
  expect((await peer.call('GET mail')).value).toHaveLength(1);
  expect((await a.engine('GET mail')).value).toHaveLength(1);
});

it('retries an invite without resending, changing it or reviving a cancelled link', async () => {
  const { a, b, c, net, ctx } = f;
  const id = randomUUID();
  const role = ctx.db
    .prepare("SELECT id FROM roles WHERE network=? AND json_extract(value,'$.name')='Guest'")
    .get(f.network)?.id;
  const body = { id, role, email: b.email, shares: [] };
  const create = (extra = {}) => a.call(`POST ${net}/invites`, { ...body, ...extra });
  const first = await create();
  expect(first.value?.invite.id).toBe(id);
  expect(first.value.mailed).toBe(true);
  expect(await create()).toEqual(first);
  expect(
    (
      await create({
        shares: [{ on: { kind: 'machine', id: a.machine }, level: 'view', agentsToo: false }],
      })
    ).error,
  ).toBe('conflict');
  expect((await create({ email: c.email })).error).toBe('conflict');
  expect((await create({ role: randomUUID() })).error).toBe('conflict');
  expect((await b.call(`POST ${net}/invites`, body)).error).toBe('no_access');
  await f.invite(c, 'Admin');
  expect((await c.call(`POST ${net}/invites`, body)).error).toBe('conflict');
  await vi.waitFor(() => expect(sink.messages()).toHaveLength(1), { timeout: 3000 });
  expect(ctx.db.prepare('SELECT * FROM sent_invites WHERE person=?').all(a.id)).toHaveLength(1);
  const rotated = await a.call(`POST ${net}/invites/${id}/link`);
  expect(rotated.value.url).not.toBe(first.value.url);
  expect((await create()).value.url).toBe(rotated.value.url);
  expect((await a.call(`DELETE ${net}/invites/${id}`)).ok).toBe(true);
  expect((await create()).error).toBe('expired');
  expect(sink.messages()).toHaveLength(1);
  f.advance(8 * 86400000);
  expect((await create()).error).toBe('expired');
  expect(ctx.db.prepare('SELECT nonce FROM invite_retries WHERE id=?').get(id)?.nonce).toBeNull();
});

it('returns the same invite link across a Cloud restart', async () => {
  const { a, net, ctx } = f;
  const role = ctx.db
    .prepare("SELECT id FROM roles WHERE network=? AND json_extract(value,'$.name')='Guest'")
    .get(f.network)?.id;
  const body = { id: randomUUID(), role, email: f.b.email, shares: [] };
  const first = await a.call(`POST ${net}/invites`, body);
  expect(first.ok).toBe(true);
  expect(first.value.mailed).toBe(true);
  await f.app.close();
  const server = await startCloud({
    data: f.data,
    origin: f.origin,
    port: 0,
    providers: {},
    clock: ctx.clock,
  });
  try {
    const response = await server.app.inject({
      method: 'POST',
      url: `/v2/${net}/invites`,
      headers: { host: 'cloud.test', authorization: `Bearer ${a.token}` },
      payload: body,
    });
    expect(response.json()).toEqual(first);
  } finally {
    await server.close();
  }
});

it('recognises the original request after a shared session ends', async () => {
  const { a, net, ctx, network } = f;
  const role = ctx.db
    .prepare("SELECT id FROM roles WHERE network=? AND json_extract(value,'$.name')='Guest'")
    .get(network)?.id;
  const on = { kind: 'session', machine: a.machine, session: 'work' };
  ctx.db.prepare("INSERT INTO live_sessions VALUES(?,?,'{}')").run(a.machine, on.session);
  const body = {
    id: randomUUID(),
    role,
    email: null,
    shares: [{ on, level: 'view', agentsToo: false }],
  };
  const first = await a.call(`POST ${net}/invites`, body);
  expect(first.ok).toBe(true);
  ctx.db.prepare('DELETE FROM live_sessions WHERE machine=?').run(a.machine);
  expect(await a.call(`POST ${net}/invites`, body)).toEqual(first);
  expect((await a.call(`POST ${net}/invites`, { ...body, shares: [] })).error).toBe('conflict');
});

it('replaces an incomplete invitation key privately on restart', async () => {
  const path = join(f.data, 'invite.key');
  if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  await f.app.close();
  writeFileSync(path, 'short');
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const server = await startCloud({
      data: f.data,
      origin: f.origin,
      port: 0,
      providers: {},
      clock: f.ctx.clock,
    });
    try {
      expect(warning).toHaveBeenCalled();
      expect(readFileSync(path)).toHaveLength(32);
      if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    } finally {
      await server.close();
    }
  } finally {
    warning.mockRestore();
  }
});

it('uses one invitation key when two servers start together', async () => {
  const { a, ctx, network, net, data, origin } = f;
  const role = ctx.db
    .prepare("SELECT id FROM roles WHERE network=? AND json_extract(value,'$.name')='Guest'")
    .get(network)?.id;
  await f.app.close();
  unlinkSync(join(data, 'invite.key'));
  const servers = await Promise.allSettled(
    [0, 1].map(() => startCloud({ data, origin, port: 0, providers: {}, clock: ctx.clock })),
  );
  const running = servers.flatMap((result) =>
    result.status === 'fulfilled' ? [result.value] : [],
  );
  try {
    expect(running).toHaveLength(2);
    const payload = { id: randomUUID(), role, email: null, shares: [] };
    const replies = await Promise.all(
      running.map(async (server) =>
        (
          await server.app.inject({
            method: 'POST',
            url: `/v2/${net}/invites`,
            headers: { host: 'cloud.test', authorization: `Bearer ${a.token}` },
            payload,
          })
        ).json(),
      ),
    );
    expect(replies[0].ok).toBe(true);
    expect(replies[1]).toEqual(replies[0]);
  } finally {
    await Promise.all(running.map((server) => server.close()));
  }
});

it.each(['sent', 'failed', 'disabled', 'link only'])(
  'keeps the first mailed result for concurrent and later retries (%s)',
  async (mode) => {
    const mailer = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 75));
      if (mode === 'failed') throw Error('not sent');
    });
    const instance = await createFixture({ mailer: mode === 'disabled' ? undefined : mailer });
    try {
      const { a, b, ctx, network, net } = instance;
      const role = ctx.db
        .prepare("SELECT id FROM roles WHERE network=? AND json_extract(value,'$.name')='Guest'")
        .get(network)?.id;
      const body = {
        id: randomUUID(),
        role,
        email: mode === 'link only' ? null : b.email,
        shares: [],
      };
      const make = () => a.call(`POST ${net}/invites`, body);
      const [first, second] = await Promise.all([make(), make()]);
      expect(first.value.mailed).toBe(mode === 'sent');
      expect(second).toEqual(first);
      expect(await make()).toEqual(first);
      expect(mailer).toHaveBeenCalledTimes(['sent', 'failed'].includes(mode) ? 1 : 0);
    } finally {
      await instance.close();
    }
  },
);

it('offers the link after ten seconds and remembers a late mail confirmation', async () => {
  let confirm!: () => void;
  const sent = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  const mailer = vi.fn(() => sent);
  const instance = await createFixture({ mailer });
  try {
    const { a, b, ctx, network, net } = instance;
    const role = ctx.db
      .prepare("SELECT id FROM roles WHERE network=? AND json_extract(value,'$.name')='Guest'")
      .get(network)?.id;
    const body = { id: randomUUID(), role, email: b.email, shares: [] };
    const make = () => a.call(`POST ${net}/invites`, body);
    const start = performance.now();
    const requests = Promise.all([make(), make()]);
    const fallback = setTimeout(confirm, 13000);
    try {
      const [first, second] = await requests;
      expect(performance.now() - start).toBeGreaterThanOrEqual(9900);
      expect(first.value.mailed).toBe(false);
      expect(second).toEqual(first);
      confirm();
      await vi.waitFor(async () =>
        expect((await make()).value).toEqual({ ...first.value, mailed: true }),
      );
      expect(mailer).toHaveBeenCalledOnce();
    } finally {
      clearTimeout(fallback);
      confirm();
    }
  } finally {
    await instance.close();
  }
}, 25000);

it.each(['rotated', 'confirmed'])(
  'preserves the current invitation mail result when a send finishes after the link was %s',
  async (mode) => {
    let finish!: () => void;
    const mailer = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = () => (mode === 'confirmed' ? reject(Error('late failure')) : resolve());
        }),
    );
    const instance = await createFixture({ mailer });
    try {
      const { a, b, ctx, network, net } = instance;
      const role = ctx.db
        .prepare("SELECT id FROM roles WHERE network=? AND json_extract(value,'$.name')='Guest'")
        .get(network)?.id;
      const id = randomUUID();
      const sent = a.call(`POST ${net}/invites`, { id, role, email: b.email, shares: [] });
      await vi.waitFor(() => expect(mailer).toHaveBeenCalledOnce());
      if (mode === 'rotated')
        expect((await a.call(`POST ${net}/invites/${id}/link`, {})).ok).toBe(true);
      else ctx.db.prepare('UPDATE invite_retries SET mailed=1 WHERE id=?').run(id);
      finish();
      await sent;
      expect(ctx.db.prepare('SELECT mailed FROM invite_retries WHERE id=?').get(id)?.mailed).toBe(
        mode === 'rotated' ? null : 1,
      );
    } finally {
      finish?.();
      await instance.close();
    }
  },
);
