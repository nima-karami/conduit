import { networkTransaction } from '@conduit/node-support/database';
import type { FastifyInstance } from 'fastify';
import { ensureHome } from '../identity/accounts';
import { check, routes } from '../identity/sessions';
import type { CloudContext } from '../module';
import type { Emit } from './module';
import { roles, withdraw } from './roles';
export function registerNetworks(app: FastifyInstance, ctx: CloudContext, emit: Emit) {
  const { db } = ctx,
    route = routes(app, ctx);
  route('PATCH networks/:id', ({ person, params, body }) => {
    check(ctx.ownerOf(params.id) === person);
    db.prepare('UPDATE networks SET name=? WHERE id=?').run(body.name, params.id);
    return {};
  });
  route('DELETE networks/:id', ({ person, params, body }) => {
    check(
      db
        .prepare('SELECT 1 FROM networks WHERE id=? AND owner=? AND name=?')
        .get(params.id, person, body.name),
    );
    networkTransaction(db, () => {
      emit({ t: 'network-deleted', network: params.id });
      db.prepare('DELETE FROM networks WHERE id=?').run(params.id);
      if (!db.prepare('SELECT 1 FROM homes WHERE person=?').get(person)) ensureHome(ctx, person);
    });
    return {};
  });
  route('POST networks/:id/machines', ({ person, params, body }) =>
    networkTransaction(db, () => {
      const id = params.id;
      check(ctx.permit(person, id, 'machines.bring'));
      const old = db
        .prepare('SELECT machine FROM brought WHERE network=? AND person=?')
        .all(id, person)
        .map((r) => String(r.machine));
      for (const machine of old)
        if (!body.machines.includes(machine)) {
          withdraw(ctx, id, machine);
          ctx.record(id, {
            who: person,
            what: 'machine-removed',
            on: { kind: 'machine', id: machine },
          });
        }
      for (const machine of new Set(body.machines)) {
        check(
          db
            .prepare(
              "SELECT 1 FROM devices WHERE id=? AND person=? AND kind='engine' AND revoked=0",
            )
            .get(machine, person),
        );
        if (old.includes(machine)) continue;
        db.prepare('INSERT INTO brought VALUES(?,?,?)').run(id, machine, person);
        ctx.record(id, {
          who: person,
          what: 'machine-added',
          on: { kind: 'machine', id: machine },
        });
      }
      return {};
    }),
  );
  route('POST networks/:id/hand-over', ({ person, params, body }) => {
    check(
      ctx.ownerOf(params.id) === person && body.to !== person && ctx.roleOf(body.to, params.id),
    );
    db.prepare('INSERT OR REPLACE INTO transfers VALUES(?,?,?)').run(
      params.id,
      body.to,
      ctx.clock(),
    );
    return {};
  });
  route('DELETE networks/:id/hand-over', ({ person, params }) => {
    check(ctx.ownerOf(params.id) === person);
    db.prepare('DELETE FROM transfers WHERE network=?').run(params.id);
    return {};
  });
  route('GET hand-overs', ({ person }) =>
    db
      .prepare(
        'SELECT network,name,owner AS "from",recipient AS "to",at FROM transfers JOIN networks ON network=id WHERE recipient=? OR owner=? ORDER BY at DESC,network LIMIT 100',
      )
      .all(person, person),
  );
  route('POST networks/:id/hand-over/answer', ({ person, params, body }) =>
    networkTransaction(db, () => {
      const id = params.id,
        from = ctx.ownerOf(id);
      check(
        from &&
          db.prepare('DELETE FROM transfers WHERE network=? AND recipient=?').run(id, person)
            .changes,
      );
      if (body.accept) {
        const available = roles(ctx, id);
        for (const [name, member] of [
          ['Owner', person],
          ['Admin', from],
        ]) {
          const target = available.find((r) => r.builtIn && r.name === name);
          check(target);
          db.prepare('UPDATE members SET role=? WHERE person=? AND network=?').run(
            target.id,
            member,
            id,
          );
        }
        db.prepare('UPDATE networks SET owner=? WHERE id=?').run(person, id);
        if (db.prepare('DELETE FROM homes WHERE person=? AND network=?').run(from, id).changes)
          ensureHome(ctx, from);
        ctx.record(id, { what: 'handed-over', who: from, person });
      }
      return {};
    }),
  );
}
