import { randomUUID } from 'node:crypto';
import { networkTransaction } from '@conduit/node-support/database';
import { type Grant, grant, type Resource, type Role } from '@conduit/protocol/network/access';
import type { CloudBody } from '@conduit/protocol/network/cloud-api';
import type { FastifyInstance } from 'fastify';
import { check, routes } from '../identity/sessions';
import type { CloudContext } from '../module';
import { rank } from './roles';
export function resourceOwner(ctx: CloudContext, on: Resource) {
  const row =
    on.kind === 'space'
      ? ctx.db.prepare('SELECT owner,name FROM spaces WHERE id=?').get(on.id)
      : ctx.db
          .prepare(
            "SELECT person AS owner,name FROM devices WHERE id=? AND kind='engine' AND revoked=0",
          )
          .get(on.kind === 'session' ? on.machine : on.id);
  check(row);
  return { owner: String(row.owner), name: String(row.name) };
}
export function shareable(
  ctx: CloudContext,
  person: string,
  network: string,
  role: Role,
  share: Pick<Grant, 'level' | 'on'>,
) {
  const { on, level } = share;
  check(resourceOwner(ctx, on).owner === person && ctx.roleOf(person, network));
  check(rank(level) <= rank(role.maxLevel));
  if (on.kind === 'space') check(level === 'view' && ctx.spaceNetwork(on.id) === network);
  if (level === 'control-start') check(on.kind === 'machine');
}
export function share(ctx: CloudContext, person: string, body: CloudBody<'PUT grants'>) {
  const { db } = ctx,
    { network, on, to, level, agentsToo } = body;
  const role = ctx.roleOf(to, network);
  check(role && person !== to);
  shareable(ctx, person, network, role, body);
  const key = JSON.stringify(on);
  const current = db
    .prepare('SELECT id FROM grants WHERE network=? AND recipient=? AND resource=?')
    .get(network, to, key);
  if (!current) {
    check(
      Number(
        db
          .prepare('SELECT count(*) AS n FROM grants WHERE network=? AND author=?')
          .get(network, person)?.n,
      ) < 750,
      'limit',
    );
    if (ctx.ownerOf(network) !== person)
      check(
        Number(
          db
            .prepare('SELECT count(*) AS n FROM grants WHERE network=? AND author<>?')
            .get(network, ctx.ownerOf(network))?.n,
        ) < 2250,
        'limit',
      );
    if (on.kind === 'space') check(ctx.spaceMembers(on.id).length < 999, 'limit');
  }
  const value = grant.parse({
    ...body,
    id: current?.id ?? randomUUID(),
    at: ctx.clock(),
    by: person,
  });
  db.prepare(
    'INSERT INTO grants VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET level=excluded.level,agents=excluded.agents,at=excluded.at',
  ).run(value.id, network, person, to, key, level, Number(agentsToo), value.at);
  if (on.kind === 'space')
    db.prepare('INSERT OR IGNORE INTO space_people VALUES(?,?)').run(on.id, to);
  ctx.record(network, { who: person, what: 'shared', person: to, on, level });
  return value;
}
const read = (r: Record<string, unknown>) =>
  grant.parse({
    id: r.id,
    network: r.network,
    to: r.recipient,
    by: r.author,
    on: JSON.parse(String(r.resource)),
    level: r.level,
    agentsToo: !!r.agents,
    at: r.at,
  });
export function grants(ctx: CloudContext, person: string) {
  return ctx.db
    .prepare('SELECT * FROM grants WHERE author=? OR recipient=?')
    .all(person, person)
    .map(read);
}
/** What this machine's owner shares, and what the owners of the spaces its sessions are in share. */
export function grantsAround(ctx: CloudContext, machine: string, owner: string) {
  return ctx.db
    .prepare(
      `SELECT * FROM grants WHERE author=?
        OR author IN (SELECT s.owner FROM assigned a JOIN spaces s ON s.id=a.space WHERE a.machine=?)`,
    )
    .all(owner, machine)
    .map(read);
}
export function unshare(ctx: CloudContext, person: string, id: string) {
  const row = ctx.db
    .prepare('DELETE FROM grants WHERE id=? AND (author=? OR recipient=?) RETURNING *')
    .get(id, person, person);
  check(row);
  ctx.record(String(row.network), {
    who: person,
    what: 'unshared',
    on: JSON.parse(String(row.resource)),
    person: String(row.recipient),
  });
}
export function registerGrants(app: FastifyInstance, ctx: CloudContext) {
  const route = routes(app, ctx);
  route('GET grants', ({ person }) => grants(ctx, person));
  route('PUT grants', ({ person, body }) =>
    networkTransaction(ctx.db, () => share(ctx, person, body)),
  );
  route('DELETE grants/:id', ({ person, params }) => {
    networkTransaction(ctx.db, () => unshare(ctx, person, params.id));
    return {};
  });
}
