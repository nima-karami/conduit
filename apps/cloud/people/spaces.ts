import { randomUUID } from 'node:crypto';
import { networkTransaction } from '@conduit/node-support/database';
import type { FastifyInstance } from 'fastify';
import { check, hash, routes } from '../identity/sessions';
import type { CloudContext } from '../module';
import { agreedTo } from './agreed';
import { grants, share, unshare } from './grants';
import type { Emit } from './module';
export function registerSpaces(app: FastifyInstance, ctx: CloudContext, emit: Emit) {
  const { db } = ctx,
    route = routes(app, ctx);
  function space(id: string, owner?: string) {
    const row = db.prepare('SELECT * FROM spaces WHERE id=?').get(id);
    check(
      row && (!owner || row.owner === owner) && ctx.roleOf(String(row.owner), String(row.network)),
    );
    return {
      ...row,
      id,
      network: String(row.network),
      owner: String(row.owner),
      people: ctx.spaceMembers(id),
    };
  }
  function create(network: string, person: string, name: string, requested?: string) {
    check(ctx.roleOf(person, network));
    const digest = hash(JSON.stringify([network, person, name]));
    if (requested) {
      const retry = db.prepare('SELECT digest FROM space_retries WHERE id=?').get(requested);
      const known = db.prepare('SELECT owner,network,name FROM spaces WHERE id=?').get(requested);
      if (retry) {
        check(retry.digest === digest, 'conflict');
        check(known, 'not_found');
        check(known.owner === person && known.network === network, 'conflict');
        return { id: requested, owner: person, network, name, people: [person] };
      }
      if (known) {
        check(
          known.owner === person && known.network === network && known.name === name,
          'conflict',
        );
        return space(requested);
      }
    }
    check(
      Number(
        db
          .prepare('SELECT count(*) AS n FROM spaces WHERE network=? AND owner=?')
          .get(network, person)?.n,
      ) < 125,
      'limit',
    );
    if (ctx.ownerOf(network) !== person)
      check(
        Number(
          db
            .prepare('SELECT count(*) AS n FROM spaces WHERE network=? AND owner<>?')
            .get(network, ctx.ownerOf(network))?.n,
        ) < 375,
        'limit',
      );
    const id = requested ?? randomUUID();
    db.prepare('INSERT INTO spaces VALUES(?,?,?,?)').run(id, network, person, name);
    if (requested)
      db.prepare('INSERT INTO space_retries(id,digest,created) VALUES(?,?,?)').run(
        id,
        digest,
        ctx.clock(),
      );
    return space(id);
  }
  route('POST spaces', ({ person, body }) =>
    networkTransaction(db, () => create(body.network, person, body.name, body.id)),
  );
  route('POST spaces/adopt', ({ person, body }) =>
    networkTransaction(db, () => {
      const { was } = body;
      if (
        was &&
        db.prepare('SELECT 1 FROM deleted_spaces WHERE space=? AND owner=?').get(was, person)
      )
        return { gone: true as const };
      const network = db.prepare('SELECT network AS id FROM homes WHERE person=?').get(person);
      check(network);
      const row = db
        .prepare('SELECT id FROM spaces WHERE owner=? AND network=? AND name=?')
        .get(person, network.id, body.name);
      return { id: String(row?.id ?? create(String(network.id), person, body.name).id) };
    }),
  );
  route('PATCH spaces/:id', ({ params, person, body }) => {
    space(params.id, person);
    check(
      db
        .prepare('UPDATE spaces SET name=? WHERE id=? AND owner=?')
        .run(body.name, params.id, person).changes,
    );
    return space(params.id);
  });
  route('DELETE spaces/:id', ({ params, person }) =>
    networkTransaction(db, () => {
      const { network, id } = space(params.id, person);
      emit({ t: 'space-deleted', space: id, network });
      db.prepare('DELETE FROM spaces WHERE id=?').run(id);
      db.prepare('INSERT OR REPLACE INTO deleted_spaces VALUES(?,?,?)').run(
        id,
        person,
        ctx.clock(),
      );
      return {};
    }),
  );
  route('PUT spaces/:id/people', ({ params, person, body }) =>
    networkTransaction(db, () => {
      const { network, id, people } = space(params.id, person);
      const target = new Set(body.people);
      target.delete(person);
      check(target.size < 1000, 'limit');
      for (const grant of grants(ctx, person))
        if (grant.on.kind === 'space' && grant.on.id === id && !target.has(grant.to))
          unshare(ctx, person, grant.id);
      for (const to of target)
        if (!people.includes(to))
          share(ctx, person, {
            on: { kind: 'space', id },
            level: 'view',
            network,
            to,
            agentsToo: false,
          });
      return space(id);
    }),
  );
  route('PUT spaces/:id/sessions', ({ params, person, body }) =>
    networkTransaction(db, () => {
      const { id, owner, people, network } = space(params.id);
      const { machine, session } = body;
      const mine = db
        .prepare("SELECT 1 FROM devices WHERE id=? AND person=? AND kind='engine' AND revoked=0")
        .get(machine, person);
      if (body.in) {
        check(mine && people.includes(person));
        db.prepare('DELETE FROM withdrawn WHERE machine=? AND session=?').run(machine, session);
        if (
          db
            .prepare('SELECT 1 FROM assigned WHERE machine=? AND session=? AND space=?')
            .get(machine, session, id)
        )
          return {};
        check(agreedTo(ctx, id, person, body.people), 'conflict');
        check(
          Number(db.prepare('SELECT count(*) AS n FROM assigned WHERE space=?').get(id)?.n) < 1500,
          'limit',
        );
        db.prepare('INSERT OR REPLACE INTO assigned VALUES(?,?,?)').run(machine, session, id);
      } else {
        check(mine || owner === person);
        if (
          !db
            .prepare('DELETE FROM assigned WHERE machine=? AND session=? AND space=?')
            .run(machine, session, id).changes
        )
          return {};
        db.prepare('INSERT OR REPLACE INTO withdrawn VALUES(?,?,?)').run(machine, session, id);
      }
      if (people.length > 1)
        ctx.record(network, {
          who: person,
          what: body.in ? 'shared' : 'unshared',
          on: { kind: 'session', machine, session },
          level: 'view',
        });
      return {};
    }),
  );
}
