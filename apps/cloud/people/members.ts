import { networkTransaction } from '@conduit/node-support/database';
import type { FastifyInstance } from 'fastify';
import { check, cookie, hash, routes } from '../identity/sessions';
import type { CloudContext } from '../module';
import type { Emit } from './module';
import { assign, below, lookup } from './roles';
export function registerMembers(app: FastifyInstance, ctx: CloudContext, emit: Emit) {
  const { db } = ctx,
    route = routes(app, ctx);
  route('GET memberships/suspended', ({ person }) =>
    db
      .prepare(`SELECT s.network,n.name,n.owner,o.name ownerName,s.person,p.name personName,s.role
  FROM suspended_members s JOIN networks n ON n.id=s.network JOIN persons p ON p.id=s.person JOIN persons o ON o.id=n.owner
  WHERE s.person=? OR n.owner=? ORDER BY n.name,p.name,s.person`)
      .all(person, person),
  );
  route('POST networks/:id/confirm-members', ({ person, params, req, body }) => {
    const network = params.id;
    const token = req.headers.authorization?.slice(7) ?? cookie(req, 'session');
    check(
      ctx.ownerOf(network) === person &&
        db
          .prepare(
            'SELECT 1 FROM sessions WHERE token=? AND person=? AND providerAt>? AND expires>?',
          )
          .get(hash(token), person, ctx.clock() - 300000, ctx.clock()),
    );
    check(ctx.members(network).length + body.people.length <= 1000, 'limit');
    networkTransaction(db, () => {
      const resume = db.prepare(
        `INSERT INTO members SELECT s.network,s.person,s.role FROM suspended_members s JOIN roles r ON r.id=s.role AND r.network=s.network WHERE s.network=? AND s.person=?`,
      );
      for (const id of body.people) check(resume.run(network, id).changes, 'not_found');
    });
    return {};
  });
  ctx.onLifecycle((event) => {
    if (event.t !== 'person-removed') return;
    const { network, person } = event;
    for (const row of db
      .prepare('SELECT id FROM spaces WHERE owner=? AND network=?')
      .all(person, network))
      emit({ t: 'space-deleted', space: String(row.id), network });
    db.prepare('DELETE FROM spaces WHERE owner=? AND network=?').run(person, network);
    db.prepare('DELETE FROM invites WHERE waiting=? AND network=?').run(person, network);
  });
  function manageable(who: string, id: string, person: string) {
    const current = ctx.roleOf(person, id);
    check(current && ctx.permit(who, id, 'people.manage'));
    below(ctx, who, id, current);
  }
  route('GET networks/:id/people/:person/effect', ({ person, params }) => {
    const { id, person: target } = params;
    if (person === target) check(ctx.roleOf(person, id));
    else manageable(person, id, target);
    // A grant can follow its machine into another network shared with the recipient.
    return db
      .prepare(`WITH leaving AS (
      SELECT machine FROM brought WHERE network=?1 AND person=?2
    ), affected AS (
      SELECT g.recipient, l.machine FROM grants g JOIN leaving l
        ON coalesce(json_extract(g.resource,'$.machine'),json_extract(g.resource,'$.id'))=l.machine
        WHERE g.network=?1 AND json_extract(g.resource,'$.kind')<>'space'
      UNION
      SELECT g.recipient,l.machine FROM grants g JOIN assigned a ON a.space=json_extract(g.resource,'$.id')
        JOIN leaving l ON l.machine=a.machine
        WHERE g.network=?1 AND json_extract(g.resource,'$.kind')='space'
    )
    SELECT (SELECT count(*) FROM leaving) AS machines,count(DISTINCT recipient) AS people
    FROM affected a WHERE NOT EXISTS(
      SELECT 1 FROM brought b JOIN members m USING(network)
      WHERE b.network<>?1 AND b.machine=a.machine AND m.person=a.recipient
    )`)
      .get({ '?1': id, '?2': target });
  });
  route('PATCH networks/:id/people/:person', ({ person, params, body }) => {
    networkTransaction(db, () => {
      manageable(person, params.id, params.person);
      const next = lookup(ctx, params.id, body.role);
      check(body.revision === undefined || next.revision === body.revision, 'conflict');
      below(ctx, person, params.id, next);
      assign(ctx, person, params.id, params.person, next);
    });
    return {};
  });
  function remove(who: string, network: string, person: string) {
    const suspended = db
      .prepare('SELECT 1 FROM suspended_members WHERE network=? AND person=?')
      .get(network, person);
    check(ctx.ownerOf(network) !== person);
    if (suspended) check(who === person || ctx.ownerOf(network) === who);
    else {
      if (who !== person) manageable(who, network, person);
      check(ctx.roleOf(person, network));
    }
    networkTransaction(db, () => {
      emit({ t: 'person-removed', network, person });
      db.prepare(
        suspended
          ? 'DELETE FROM suspended_members WHERE network=? AND person=?'
          : 'DELETE FROM members WHERE network=? AND person=?',
      ).run(network, person);
      ctx.record(network, { what: who === person ? 'left' : 'removed', who, person });
    });
    return {};
  }
  route('DELETE networks/:id/people/:person', ({ person, params }) => {
    return remove(person, params.id, params.person);
  });
  route('POST networks/:id/leave', ({ person, params }) => remove(person, params.id, person));
}
