import { randomUUID } from 'node:crypto';
import { networkTransaction } from '@conduit/node-support/database';
import { JOIN_LIFETIME_MS } from '@conduit/protocol/network/identity';
import type { FastifyInstance } from 'fastify';
import type { CloudContext } from '../module';
import { createShares } from '../shares';
import { announce, type Devices } from './devices';
import { shortCode } from './join';
import { approve, purpose } from './passkeys';
import { check, hash, routes, source } from './sessions';
export function registerDesktop(
  app: FastifyInstance,
  ctx: CloudContext,
  devices: Devices,
  origin: string,
) {
  const route = routes(app, ctx),
    { db, clock } = ctx;
  function lookup(id: string) {
    const row = db
      .prepare('SELECT * FROM desktop WHERE id=? AND expires>? AND tries<5')
      .get(id, clock());
    check(row, 'expired');
    return row;
  }
  const started = createShares(200, undefined, clock);
  route('POST desktop/start', async ({ body, req }) => {
    await devices.verify(body.client);
    if (body.engine) await devices.verify(body.engine);
    check(Number(db.prepare('SELECT count(*) AS n FROM desktop').get()?.n) < 10000, 'limit');

    check(body.client.system, 'invalid');
    check(started(source(req), 1, JOIN_LIFETIME_MS), 'limit');
    const id = randomUUID(),
      expiresAt = clock() + JOIN_LIFETIME_MS;
    db.prepare('INSERT INTO desktop(id,details,expires) VALUES(?,?,?)').run(
      id,
      JSON.stringify(body),
      expiresAt,
    );
    return { id, url: `${origin}/desktop/${id}`, expiresAt };
  });
  route('GET desktop/:id', ({ params }) => {
    const row = lookup(params.id),
      { client, engine } = JSON.parse(String(row.details));
    check(!row.person, 'expired');
    return {
      name: client.name,
      system: client.system,
      addsMachine: !!engine,
      expiresAt: row.expires,
    };
  });
  route('POST desktop/:id/options', ({ params, person }) => {
    check(!lookup(params.id).person, 'expired');
    return ctx.hasPasskey(person) ? ctx.passkeyOptions(person, purpose(params.id)) : null;
  });
  route('POST desktop/:id/approve', async ({ params, person, body }) => {
    await approve(ctx, person, purpose(params.id), body.assertion);
    const row = lookup(params.id),
      code = shortCode();
    check(!row.person, 'expired');
    const { engine } = JSON.parse(String(row.details));
    if (engine) devices.available(engine, person);
    db.prepare('UPDATE desktop SET person=?,code=? WHERE id=?').run(person, hash(code), params.id);
    return { code, open: `conduit://sign-in?id=${params.id}&code=${code}` };
  });
  route('POST desktop/finish', async ({ body }) => {
    const row = lookup(body.id);
    const { client, engine, codeChallenge, finished } = JSON.parse(String(row.details));
    if (!row.person || hash(body.code) !== row.code || hash(body.verifier) !== codeChallenge) {
      db.prepare('UPDATE desktop SET tries=tries+1 WHERE id=?').run(body.id);
      check(false);
    }
    type Issued = { machine: string; certificate: string };
    type Receipt = { client: Issued; engine?: Issued };
    function reply(result: Receipt) {
      for (const device of [result.client, result.engine])
        if (device)
          check(
            db
              .prepare('SELECT 1 FROM devices WHERE id=? AND person=? AND revoked=0')
              .get(device.machine, row.person),
            'expired',
          );
      return { client: result.client.certificate, engine: result.engine?.certificate ?? null };
    }
    if (finished) return reply(finished);
    const saveClient = await devices.prepareEnrollment(String(row.person), client);
    const saveEngine = engine ? await devices.prepareEnrollment(String(row.person), engine) : null;
    const saved = networkTransaction(db, () => {
      // A concurrent finish can complete while the certificates are being signed.
      const current = lookup(body.id);
      const previous = JSON.parse(String(current.details)).finished;
      if (previous) return { created: false, receipt: previous as Receipt };
      const result = { client: saveClient(), engine: saveEngine?.() };
      db.prepare(
        "UPDATE desktop SET details=json_set(details,'$.finished',json(?)) WHERE id=?",
      ).run(JSON.stringify(result), body.id);
      return { created: true, receipt: result };
    });
    if (saved.created)
      for (const device of [saved.receipt.client, saved.receipt.engine])
        if (device)
          announce(ctx, String(row.person), { t: 'device-signed-in', device: device.machine });
    return reply(saved.receipt);
  });
}
