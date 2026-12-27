import { accessSnapshot, SNAPSHOT_TYPE } from '@conduit/protocol/network/access';
import { SNAPSHOT_CHARS } from '@conduit/protocol/network/result';
import type { Signer } from '../identity/devices';
import type { CloudContext } from '../module';
import { grantsAround } from '../people/grants';
export function revision(ctx: CloudContext) {
  return Number(ctx.db.prepare('SELECT access FROM revisions').get()?.access);
}
export function snapshot(
  ctx: CloudContext,
  signer: Signer,
  origin: string,
  engine: string,
  owner: string,
) {
  const { db } = ctx;
  const spaces = db
    .prepare(
      'SELECT space,json_group_array(session) AS sessions FROM assigned WHERE machine=? GROUP BY space',
    )
    .all(engine)
    .map((r) => ({
      id: String(r.space),
      sessions: JSON.parse(String(r.sessions)),
      people: ctx.spaceMembers(String(r.space)),
    }));
  const ids = new Set(spaces.map((s) => s.id));
  const all = grantsAround(ctx, engine, owner);
  const relevant = all.filter((g) =>
    g.on.kind === 'space'
      ? ids.has(g.on.id)
      : g.on.kind === 'machine'
        ? g.on.id === engine
        : g.on.machine === engine,
  );
  const revokedDevices = db
    .prepare(
      `WITH ranked AS (
        SELECT id,person,row_number() OVER(PARTITION BY person ORDER BY until DESC,id) AS pos
        FROM revoked_devices WHERE until>? AND person IN (
          SELECT person FROM engine_paths WHERE machine=?
          UNION SELECT person FROM past_paths WHERE machine=? AND until>?
        )
      )
      SELECT id FROM ranked WHERE pos<=max(1,min(50,5000/(SELECT count(DISTINCT person) FROM ranked)))
      ORDER BY pos,person`,
    )
    .all(ctx.clock(), engine, engine, ctx.clock())
    .map((r) => r.id);
  const home = db
    .prepare(
      'SELECT network FROM homes JOIN networks ON homes.network=networks.id WHERE person=? AND owner=?',
    )
    .get(owner, owner);
  const people = home
    ? db
        .prepare(`
    SELECT person FROM members WHERE network=?
    UNION
    SELECT person FROM suspended_members WHERE network=?
    ORDER BY person LIMIT 1001
  `)
        .all(String(home.network), String(home.network))
        .map((row) => String(row.person))
    : undefined;
  const ownerMembers = home && people ? { network: String(home.network), people } : undefined;
  const claims = {
    ownerMembers: undefined as { network: string; people: string[] } | undefined,
    iss: origin,
    engine,
    owner,
    revision: revision(ctx),
    grants: relevant,
    spaces,
    ownDevices: ctx.devicesOf(owner),
    revokedDevices,
    issuedAt: ctx.clock(),
  };
  // Keep assigned sessions and revocations first. Add complete spaces only,
  // reserving room for the JWS header, signature and base64 expansion.
  let remaining =
    Math.floor((SNAPSHOT_CHARS * 3) / 4) - 1024 - Buffer.byteLength(JSON.stringify(claims));
  if (
    ownerMembers &&
    ownerMembers.people.length <= 1000 &&
    Buffer.byteLength(JSON.stringify({ ownerMembers })) <= remaining
  ) {
    claims.ownerMembers = ownerMembers;
    remaining -= Buffer.byteLength(JSON.stringify({ ownerMembers }));
  }
  const bySpace = new Map<string, typeof all>();
  for (const g of all)
    if (g.on.kind === 'space') {
      const group = bySpace.get(g.on.id) ?? [];
      group.push(g);
      bySpace.set(g.on.id, group);
    }
  for (const row of db
    .prepare(`SELECT s.id FROM spaces s JOIN members m ON m.network=s.network AND m.person=s.owner
    WHERE s.owner=? ORDER BY EXISTS(SELECT 1 FROM space_people WHERE space=s.id) DESC,s.id`)
    .iterate(owner)) {
    if (claims.spaces.length >= 1000 || remaining <= 0) break;
    const id = String(row.id);
    if (ids.has(id)) continue;
    const extra = bySpace.get(id) ?? [];
    if (claims.grants.length + extra.length > 5000) continue;
    const entry = { id, people: ctx.spaceMembers(id), sessions: [] };
    const bytes = Buffer.byteLength(JSON.stringify([entry, ...extra]));
    if (bytes > remaining) continue;
    remaining -= bytes;
    claims.spaces.push(entry);
    claims.grants.push(...extra);
  }
  return signer.sign(SNAPSHOT_TYPE, accessSnapshot.parse(claims));
}
export function createRouting(ctx: CloudContext, includeOffline = false) {
  let cached = -1;
  const paths = new Map<string, boolean>();
  const { db } = ctx;
  function allows(machine: string, person: string, agent: boolean) {
    const direct = db
      .prepare(`SELECT 1 FROM grants WHERE recipient=? AND (?=0 OR agents=1) AND
 (json_extract(resource,'$.machine')=? OR (json_extract(resource,'$.kind')='machine' AND json_extract(resource,'$.id')=?))`)
      .get(person, Number(agent), machine, machine);
    if (direct) return true;
    return !!db
      .prepare(`SELECT 1 FROM assigned a JOIN spaces s ON a.space=s.id
 LEFT JOIN space_people p ON p.space=s.id AND p.person=?
 LEFT JOIN grants g ON json_extract(g.resource,'$.id')=s.id AND g.recipient=?
 WHERE a.machine=? AND (s.owner=? OR p.person IS NOT NULL) AND (?=0 OR g.agents=1)`)
      .get(person, person, machine, person, Number(agent));
  }
  function compute(from: string, to: string) {
    const device = db.prepare(
      `SELECT d.kind,d.person,coalesce(h.remote,1) AS remote FROM devices d LEFT JOIN presence h ON h.machine=d.id WHERE d.id=? AND d.revoked=0`,
    );
    const a = device.get(from),
      b = device.get(to);
    if (!a || !b || (!includeOffline && (!a.remote || !b.remote))) return false;
    if (a.person === b.person) return true;
    return (
      (a.kind === 'engine' && allows(from, String(b.person), b.kind === 'engine')) ||
      (b.kind === 'engine' && allows(to, String(a.person), a.kind === 'engine'))
    );
  }
  return (from: string, to: string) => {
    const current = revision(ctx);
    if (cached !== current || paths.size >= 10000) {
      paths.clear();
      cached = current;
    }
    const key = `${from}/${to}`;
    let allowed = paths.get(key);
    if (allowed === undefined) {
      allowed = compute(from, to);
      paths.set(key, allowed);
    }
    return allowed;
  };
}
