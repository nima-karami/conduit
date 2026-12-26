import { randomInt } from 'node:crypto';
import { networkTransaction } from '@conduit/node-support/database';
import { JOIN_LIFETIME_MS } from '@conduit/protocol/network/identity';
import type { FastifyInstance } from 'fastify';
import type { CloudContext } from '../module';
import { createShares } from '../shares';
import { announce, type Devices } from './devices';
import { approve, purpose } from './passkeys';
import { address, check, hash, routes, secret, source } from './sessions';
export function shortCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const group = () =>
    Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return `${group()}-${group()}`;
}
export function registerJoin(
  app: FastifyInstance,
  ctx: CloudContext,
  devices: Devices,
  origin: string,
) {
  const route = routes(app, ctx),
    { db, clock } = ctx;
  const started = createShares(200, undefined, clock);
  route('POST join', async ({ body, req }) => {
    await devices.verify(body);
    check(Number(db.prepare('SELECT count(*) AS n FROM joins').get()?.n) < 10000, 'limit');
    check(started(source(req), 1, JOIN_LIFETIME_MS), 'limit');
    const code = shortCode(),
      token = secret(),
      expiresAt = clock() + JOIN_LIFETIME_MS;
    db.prepare(
      "INSERT INTO joins(code,secret,details,expires,state,address) VALUES(?,?,?,?,'waiting',?)",
    ).run(hash(code), hash(token), JSON.stringify(body), expiresAt, address(req));
    return { code, secret: token, expiresAt, verifyUrl: `${origin}/join/${code}`, pollMs: 2000 };
  });
  route('POST join/poll', ({ body }) => {
    const row = db
      .prepare('SELECT * FROM joins WHERE secret=? AND expires>?')
      .get(hash(body.secret), clock());
    if (!row) return { state: 'expired' };
    if (row.state === 'connected') {
      const device = db
        .prepare('SELECT certificate FROM devices WHERE id=? AND revoked=0')
        .get(row.machine);
      return device
        ? { state: 'connected', certificate: device.certificate }
        : { state: 'refused' };
    }
    if (row.state === 'owned')
      return {
        state: 'owned',
        owner: db.prepare('SELECT name FROM persons WHERE id=?').get(row.person)?.name,
      };
    return { state: row.state };
  });
  function lookup(code: string, person: string) {
    const attempts = db
      .prepare("SELECT count(*) AS n FROM flows WHERE kind='guess' AND person=? AND expires>?")
      .get(person, clock());
    check(Number(attempts?.n) < 5, 'limit');
    const row = db
      .prepare('SELECT * FROM joins WHERE code=? AND expires>?')
      .get(hash(code), clock());
    if (!row)
      db.prepare("INSERT INTO flows VALUES(?,'guess',?,NULL,?)").run(
        secret(),
        person,
        clock() + JOIN_LIFETIME_MS,
      );
    check(row, 'expired');
    return row;
  }
  route('GET join/:code', ({ params, person, req }) => {
    const row = lookup(params.code, person);
    check(row.state === 'waiting', 'expired');
    const { name, system } = JSON.parse(String(row.details));
    return {
      name,
      system,
      expiresAt: row.expires,
      startedAt: Number(row.expires) - JOIN_LIFETIME_MS,
      from: {
        address: row.address,
        same: row.address !== 'unknown' && address(req) === row.address,
      },
    };
  });
  route('POST join/:code/options', ({ params, person }) => {
    check(lookup(params.code, person).state === 'waiting', 'expired');
    return ctx.hasPasskey(person) ? ctx.passkeyOptions(person, purpose(params.code)) : null;
  });
  route('POST join/:code/refuse', ({ params, person }) => {
    const row = lookup(params.code, person);
    check(row.state === 'waiting', 'expired');
    db.prepare("UPDATE joins SET state='refused' WHERE code=?").run(row.code);
    return {};
  });
  const connecting = new Map<string, Promise<{ machine: string }>>();
  route('POST join/:code/connect', async ({ params, person, body }) => {
    const key = `${person}/${params.code}`;
    const active = connecting.get(key);
    if (active) return active;
    const task = connect(params, person, body);
    connecting.set(key, task);
    try {
      return await task;
    } finally {
      connecting.delete(key);
    }
  });
  async function connect(
    params: Record<string, string>,
    person: string,
    body: { assertion?: Record<string, unknown> },
  ) {
    const first = lookup(params.code, person);
    if (first.state === 'waiting') await approve(ctx, person, purpose(params.code), body.assertion);
    const row = lookup(params.code, person);
    if (row.state === 'connected' && row.person === person) return { machine: String(row.machine) };
    check(row.state === 'waiting', 'expired');
    const details = JSON.parse(String(row.details)),
      existing = devices.owner(details);
    if (existing && existing.person !== person) {
      db.prepare("UPDATE joins SET state='owned',person=? WHERE code=?").run(
        existing.person,
        row.code,
      );
      check(false, 'conflict');
    }
    const save = await devices.prepareEnrollment(person, details);
    const current = lookup(params.code, person);
    if (current.state === 'connected' && current.person === person)
      return { machine: String(current.machine) };
    check(current.state === 'waiting', 'expired');
    const machine = networkTransaction(db, () => {
      const { machine } = save();
      db.prepare("UPDATE joins SET state='connected',person=?,machine=? WHERE code=?").run(
        person,
        machine,
        row.code,
      );
      return machine;
    });
    announce(ctx, person, { t: 'device-signed-in', device: machine });
    return { machine };
  }
}
