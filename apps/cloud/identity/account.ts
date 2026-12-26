import { networkTransaction } from '@conduit/node-support/database';
import type { FastifyInstance } from 'fastify';
import type { CloudContext, Lifecycle } from '../module';

import { revoke } from './devices';
import { approve, purpose } from './passkeys';
import { check, routes, setCookie } from './sessions';
export function registerAccount(
  app: FastifyInstance,
  ctx: CloudContext,
  emit: (event: Lifecycle) => void,
) {
  const { db } = ctx,
    route = routes(app, ctx);
  function account(person: string, current: string | null) {
    const row = db.prepare('SELECT id,name,email,picture FROM persons WHERE id=?').get(person);
    check(row);
    return {
      ...row,
      picture: row.picture ?? undefined,
      providers: db
        .prepare('SELECT provider FROM providers WHERE person=?')
        .all(person)
        .map((r) => r.provider),
      passkeys: db.prepare('SELECT id,name,addedAt FROM passkeys WHERE person=?').all(person),
      owned: db
        .prepare('SELECT id,name FROM networks WHERE owner=?')
        .all(person)
        .map((n) => ({ ...n, members: ctx.members(String(n.id)).length })),
      devices: db
        .prepare(
          'SELECT id,kind,name,system,seen AS lastSeen FROM devices WHERE person=? AND revoked=0',
        )
        .all(person)
        .map((r) => ({ ...r, current: r.id === current })),
    };
  }
  route('GET account', ({ person, caller }) => account(person, caller.device));
  route('PATCH account', ({ person, caller, body }) => {
    db.prepare('UPDATE persons SET name=? WHERE id=?').run(body.name, person);
    return account(person, caller.device);
  });
  const prefs = (person: string) =>
    JSON.parse(String(db.prepare('SELECT prefs FROM persons WHERE id=?').get(person)?.prefs));
  route('GET preferences', ({ person }) => prefs(person));
  route('PATCH preferences', ({ person, body }) => {
    const value = { ...prefs(person), ...body };
    db.prepare('UPDATE persons SET prefs=? WHERE id=?').run(JSON.stringify(value), person);
    return value;
  });
  route('POST auth/sign-out', ({ person, caller, reply }) => {
    check(caller.device);
    revoke(ctx, person, caller.device);
    setCookie(reply, 'session', '', 0);
    return {};
  });
  route('POST account/delete-options', ({ person }) =>
    ctx.hasPasskey(person) ? ctx.passkeyOptions(person, purpose(person, 'delete-account')) : null,
  );
  route('DELETE account', async ({ person, body, reply }) => {
    await approve(ctx, person, purpose(person, 'delete-account'), body.assertion);
    const devices = ctx.devicesOf(person);
    networkTransaction(db, () => {
      for (const { network } of db
        .prepare('SELECT network FROM members WHERE person=?')
        .all(person)) {
        const id = String(network);
        if (ctx.ownerOf(id) === person) {
          check(ctx.members(id).length === 1, 'conflict');
          emit({ t: 'network-deleted', network: id });
        } else emit({ t: 'person-removed', network: id, person });
      }

      db.prepare(
        "UPDATE activity SET value=json_set(value,'$.who',null) WHERE json_extract(value,'$.who')=?",
      ).run(person);
      db.prepare(
        "UPDATE activity SET value=json_remove(value,'$.person') WHERE json_extract(value,'$.person')=?",
      ).run(person);
      db.prepare('DELETE FROM persons WHERE id=?').run(person);
      const anonymous = crypto.randomUUID();
      for (const table of ['revoked_devices', 'past_paths'])
        db.prepare(`UPDATE ${table} SET person=? WHERE person=?`).run(anonymous, person);
    });
    for (const device of devices) ctx.notify(device, { t: 'signed-out' });
    setCookie(reply, 'session', '', 0);
    return {};
  });
}
