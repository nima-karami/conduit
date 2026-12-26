import { randomUUID } from 'node:crypto';
import { networkTransaction } from '@conduit/node-support/database';
import { type Level, level, type Role, role } from '@conduit/protocol/network/access';
import type { FastifyInstance } from 'fastify';
import { check, Failure, routes } from '../identity/sessions';
import type { CloudContext } from '../module';
export const rank = (value: Level) => level.options.indexOf(value);
export function roles(ctx: CloudContext, network: string) {
  return ctx.db
    .prepare('SELECT value FROM roles WHERE network=?')
    .all(network)
    .map((r) => role.parse(JSON.parse(String(r.value))));
}
export function lookup(ctx: CloudContext, network: string, id: string) {
  const row = ctx.db.prepare('SELECT value FROM roles WHERE id=? AND network=?').get(id, network);
  check(row, 'not_found');
  return role.parse(JSON.parse(String(row.value)));
}
export function below(ctx: CloudContext, person: string, network: string, target: Role) {
  const editor = ctx.roleOf(person, network);
  check(
    editor &&
      target.permissions.length < editor.permissions.length &&
      target.permissions.every((p) => editor.permissions.includes(p)) &&
      rank(target.maxLevel) <= rank(editor.maxLevel),
  );
}
export function assign(
  ctx: CloudContext,
  who: string,
  network: string,
  person: string,
  next: Role,
) {
  const { db } = ctx;
  check(ctx.ownerOf(network) !== person);
  check(
    db
      .prepare('UPDATE members SET role=? WHERE person=? AND network=?')
      .run(next.id, person, network).changes,
  );
  ctx.record(network, { who, what: 'role-changed', person, role: next.id });
  for (const row of db
    .prepare('SELECT * FROM grants WHERE network=? AND recipient=?')
    .all(network, person)) {
    if (rank(level.parse(row.level)) <= rank(next.maxLevel)) continue;
    db.prepare('UPDATE grants SET level=? WHERE id=?').run(next.maxLevel, row.id);
    ctx.record(network, {
      who,
      what: 'shared',
      on: JSON.parse(String(row.resource)),
      person,
      level: next.maxLevel,
    });
  }
  if (!next.permissions.includes('machines.bring'))
    for (const r of db
      .prepare('SELECT machine FROM brought WHERE network=? AND person=?')
      .all(network, person))
      withdraw(ctx, network, String(r.machine));
  if (!next.permissions.includes('people.manage'))
    db.prepare('DELETE FROM invites WHERE network=? AND author=?').run(network, person);
}
export function registerRoles(app: FastifyInstance, ctx: CloudContext) {
  const route = routes(app, ctx),
    { db } = ctx;
  route('GET networks/:id/roles', ({ person, params }) => {
    check(ctx.roleOf(person, params.id));
    return roles(ctx, params.id);
  });
  function save(person: string, network: string, value: Role, old?: Role) {
    check(ctx.permit(person, network, 'roles.manage') && !old?.builtIn);
    if (!old) check(roles(ctx, network).length < 100, 'limit');
    if (old) below(ctx, person, network, old);
    below(ctx, person, network, value);
    check(new Set(value.permissions).size === value.permissions.length, 'invalid');
    check(
      !roles(ctx, network).some(
        (r) => r.id !== value.id && r.name.toLowerCase() === value.name.toLowerCase(),
      ),
      'conflict',
    );
    if (old && old.revision !== value.revision) throw new Failure('conflict', old);
    const next = { ...value, revision: value.revision + 1 };
    return networkTransaction(db, () => {
      db.prepare(
        'INSERT INTO roles VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
      ).run(next.id, network, JSON.stringify(next));
      ctx.record(network, { who: person, what: 'role-edited', role: next.id });
      for (const member of db.prepare('SELECT person FROM members WHERE role=?').all(next.id))
        assign(ctx, person, network, String(member.person), next);
      return next;
    });
  }
  route('POST networks/:id/roles', ({ params, person, body }) =>
    save(person, params.id, { ...body, id: randomUUID(), builtIn: false, revision: 0 }),
  );
  route('PUT networks/:id/roles/:role', ({ params, person, body }) =>
    save(
      person,
      params.id,
      { ...body, id: params.role, builtIn: false },
      lookup(ctx, params.id, params.role),
    ),
  );
  route('DELETE networks/:id/roles/:role', ({ person, params, body }) =>
    networkTransaction(db, () => {
      const { id, role } = params,
        old = lookup(ctx, id, role);
      check(ctx.permit(person, id, 'roles.manage') && !old.builtIn);
      below(ctx, person, id, old);
      const members = db.prepare('SELECT person FROM members WHERE role=?').all(role);
      if (members.length || db.prepare('SELECT 1 FROM suspended_members WHERE role=?').get(role)) {
        check(body.replacement && body.replacement !== role, 'conflict');
        const next = lookup(ctx, id, body.replacement);
        below(ctx, person, id, next);
        db.prepare('UPDATE suspended_members SET role=? WHERE role=?').run(next.id, role);
        for (const member of members) assign(ctx, person, id, String(member.person), next);
      }
      db.prepare('DELETE FROM roles WHERE id=?').run(role);
      ctx.record(id, { who: person, what: 'role-edited', role });
      return {};
    }),
  );
}

export function withdraw(ctx: CloudContext, network: string, machine: string) {
  const { db } = ctx;
  db.prepare('DELETE FROM brought WHERE network=? AND machine=?').run(network, machine);
  db.prepare(
    "DELETE FROM requests WHERE network=? AND coalesce(json_extract(resource,'$.machine'),json_extract(resource,'$.id'))=?",
  ).run(network, machine);
  db.prepare(
    'DELETE FROM assigned WHERE machine=? AND space IN (SELECT id FROM spaces WHERE network=?)',
  ).run(machine, network);
  for (const row of db
    .prepare(
      "SELECT * FROM grants WHERE network=? AND coalesce(json_extract(resource,'$.machine'),json_extract(resource,'$.id'))=?",
    )
    .all(network, machine)) {
    const other = db
      .prepare(
        'SELECT b.network FROM brought b JOIN members m USING(network) WHERE b.machine=? AND m.person=?',
      )
      .all(machine, row.recipient);
    db.prepare('DELETE FROM grants WHERE id=?').run(row.id);
    const on = JSON.parse(String(row.resource));
    ctx.record(network, {
      who: String(row.author),
      what: 'unshared',
      person: String(row.recipient),
      on,
    });
    for (const alt of other) {
      const target = String(alt.network),
        person = String(row.recipient);
      const role = ctx.roleOf(person, target);
      if (!role) continue;
      const old = db
        .prepare('SELECT * FROM grants WHERE network=? AND recipient=? AND resource=?')
        .get(target, person, row.resource);
      const value = level.parse(row.level);
      const next = rank(value) > rank(role.maxLevel) ? role.maxLevel : value;
      const best = old && rank(level.parse(old.level)) > rank(next) ? level.parse(old.level) : next;
      db.prepare('INSERT OR REPLACE INTO grants VALUES(?,?,?,?,?,?,?,?)').run(
        old?.id ?? row.id,
        target,
        row.author,
        person,
        row.resource,
        best,
        old?.agents || row.agents,
        ctx.clock(),
      );
      ctx.record(target, { who: String(row.author), what: 'shared', person, on, level: best });
      break;
    }
  }
}
