import { randomUUID } from 'node:crypto';
import { networkTransaction } from '@conduit/node-support/database';
import { level as accessLevel, type Level } from '@conduit/protocol/network/access';
import type { FastifyInstance } from 'fastify';
import { announce } from '../identity/devices';
import { check, routes } from '../identity/sessions';
import type { CloudContext } from '../module';
import { resourceOwner, share, shareable } from './grants';
import { rank } from './roles';

function sessionRequestNetwork(ctx: CloudContext, person: string, owner: string, level: Level) {
  return ctx.db
    .prepare(
      'SELECT m.network FROM members m JOIN members o USING(network) WHERE m.person=? AND o.person=? ORDER BY m.network',
    )
    .all(person, owner)
    .map((row) => String(row.network))
    .find((network) => {
      const role = ctx.roleOf(person, network);
      return role && rank(role.maxLevel) >= rank(level);
    });
}

export function registerRequests(app: FastifyInstance, ctx: CloudContext) {
  const { db } = ctx,
    route = routes(app, ctx);
  function notify(person: string) {
    const count = Number(
      db.prepare('SELECT count(*) AS n FROM requests WHERE owner=?').get(person)?.n,
    );
    announce(ctx, person, { t: 'requests', count });
  }
  route('GET access-requests', ({ person }) =>
    db
      .prepare('SELECT * FROM requests WHERE person=? OR owner=?')
      .all(person, person)
      .map((r) => ({
        id: r.id,
        from: r.person,
        on: JSON.parse(String(r.resource)),
        at: r.at,
        ...(r.level ? { level: accessLevel.parse(r.level) } : {}),
      })),
  );
  route('POST access-requests', ({ person, body }) => {
    const { on, level } = body,
      { owner } = resourceOwner(ctx, on);
    check(owner !== person);
    const machine = on.kind === 'session' ? on.machine : on.id;
    const network =
      level && on.kind === 'session'
        ? sessionRequestNetwork(ctx, person, owner, level)
        : on.kind === 'space'
          ? ctx.spaceNetwork(on.id)
          : db
              .prepare(
                'SELECT network FROM brought JOIN members USING(network) WHERE machine=? AND members.person=?',
              )
              .get(machine, person)?.network;
    const role = network && ctx.roleOf(person, String(network));
    check(network && role);
    if (level) shareable(ctx, owner, String(network), role, { on, level });
    if (on.kind === 'machine') check(ctx.permit(person, String(network), 'people.see-all'));
    const id = randomUUID(),
      at = ctx.clock();
    check(
      db
        .prepare(
          'INSERT OR IGNORE INTO requests(id,network,person,owner,resource,at,level) VALUES(?,?,?,?,?,?,?)',
        )
        .run(id, network, person, owner, JSON.stringify(on), at, level ?? null).changes,
      'conflict',
    );
    notify(owner);
    notify(person);
    return { id, from: person, on, at, ...(level ? { level } : {}) };
  });
  route('DELETE access-requests/:id', ({ person, params }) => {
    const row = db
      .prepare('DELETE FROM requests WHERE id=? AND person=? RETURNING owner')
      .get(params.id, person);
    check(row);
    notify(String(row.owner));
    notify(person);
    return {};
  });
  route('POST access-requests/:id/answer', ({ params, person, body }) => {
    const answered = networkTransaction(db, () => {
      const row = db
        .prepare('DELETE FROM requests WHERE id=? AND owner=? RETURNING *')
        .get(params.id, person);
      check(row);
      if (body.level)
        share(ctx, person, {
          network: String(row.network),
          on: JSON.parse(String(row.resource)),
          level: body.level,
          agentsToo: false,
          to: String(row.person),
        });
      return row;
    });
    announce(ctx, String(answered.person), {
      t: 'request-answered',
      on: JSON.parse(String(answered.resource)),
      allowed: !!body.level,
    });
    notify(person);
    return {};
  });
}
