import type { Level } from '@conduit/protocol/network/access';
import type { Directory, SessionAddress, SessionEntry } from '@conduit/protocol/network/directory';
import type { CloudContext } from '../module';
import { grants } from '../people/grants';
import { rank } from '../people/roles';
import { revision } from './snapshots';
export function directoryRevision(ctx: CloudContext) {
  return (
    revision(ctx) + Number(ctx.db.prepare('SELECT value FROM directory_revision').get()?.value)
  );
}
function strongest(a?: Level, b?: Level): Level | undefined {
  return b && (!a || rank(b) > rank(a)) ? b : a;
}
export function view(ctx: CloudContext, me: string): Directory {
  const { db } = ctx;
  const networks = db
    .prepare('SELECT id,name,owner FROM networks JOIN members ON network=id WHERE person=?')
    .all(me)
    .map((r) => ({ id: String(r.id), name: String(r.name), owner: String(r.owner) }));
  const machines: Directory['machines'] = [],
    people: Directory['people'] = [],
    spaces: Directory['spaces'] = [],
    sessions: Directory['sessions'] = [];
  const visible = new Set([me]),
    locked = new Set<string>();
  const roles = new Map<string, { network: string; role: string }[]>();
  for (const { id } of networks) {
    const all = ctx.permit(me, id, 'people.see-all');
    for (const r of db.prepare('SELECT person,role FROM members WHERE network=?').all(id)) {
      const who = String(r.person);
      if (all) visible.add(who);
      const list = roles.get(who) ?? [];
      list.push({ network: id, role: String(r.role) });
      roles.set(who, list);
    }
    if (all)
      for (const r of db.prepare('SELECT machine FROM brought WHERE network=?').all(id))
        locked.add(String(r.machine));
  }
  const levels = new Map<string, Level>();
  const agentLevels = new Map<string, Level>();
  for (const g of grants(ctx, me)) {
    visible.add(g.by);
    visible.add(g.to);
    if (g.to !== me) continue;
    const key =
      g.on.kind === 'session'
        ? `${g.on.machine}/${g.on.session}`
        : g.on.kind === 'space'
          ? `space:${g.on.id}`
          : g.on.id;
    if (g.agentsToo && strongest(agentLevels.get(key), g.level) === g.level)
      agentLevels.set(key, g.level);
    if (g.on.kind !== 'space' && strongest(levels.get(key), g.level) === g.level)
      levels.set(key, g.level);
  }
  const spaceIds = new Set<string>();
  for (const row of db
    .prepare(
      'SELECT * FROM spaces WHERE (owner=? OR id IN (SELECT space FROM space_people WHERE person=?)) AND network IN (SELECT network FROM members WHERE person=?)',
    )
    .all(me, me, me)) {
    const id = String(row.id),
      members = ctx.spaceMembers(id);
    spaceIds.add(id);
    for (const who of members) visible.add(who);
    spaces.push({
      id,
      owner: String(row.owner),
      name: String(row.name),
      network: String(row.network),
      people: members,
    });
  }
  const edges: Directory['connections'] = [];
  const addresses = new Set<string>();
  const byMachine = new Map<
    string,
    { owner: string; name: string; access: Level | 'owner' | undefined; online: boolean }
  >();
  for (const r of db
    .prepare(
      `SELECT d.id,d.person,d.name,d.details,p.at,p.info,p.connections,p.online FROM devices d LEFT JOIN presence p ON d.id=p.machine WHERE kind='engine' AND revoked=0 AND (d.id IN (SELECT machine FROM engine_paths WHERE person=?) OR d.id IN (SELECT value FROM json_each(?)))`,
    )
    .all(me, JSON.stringify([...locked]))) {
    const id = String(r.id),
      owner = String(r.person),
      name = String(r.name);
    const info = r.info ? JSON.parse(String(r.info)) : null;
    const access = owner === me ? 'owner' : levels.get(id);
    // Not from the clock: a change that is not stored yet would be shown here and never told.
    const online = !!r.online;
    byMachine.set(id, { owner, name: info?.name ?? name, access, online });
    if (access) {
      const details = JSON.parse(String(r.details));
      const { asks, ...reported } = info ?? {};
      machines.push({
        ...(owner === me && asks && { asks }),
        ...(info
          ? reported
          : {
              name,
              form: details.form,
              version: details.version,
              remoteAccess: true,
              agents: [],
            }),
        id,
        owner,
        system: details.system,
        access,
        lastSeen: Number(r.at ?? 0),
        online,
      });
    } else if (locked.has(id)) machines.push({ id, owner, name, access: 'locked' });
    if (r.connections) edges.push(...JSON.parse(String(r.connections)));
  }
  for (const r of db
    .prepare(
      'SELECT l.machine,l.session,l.value,a.space FROM live_sessions l LEFT JOIN assigned a USING(machine,session) WHERE l.machine IN (SELECT machine FROM engine_paths WHERE person=?)',
    )
    .iterate(me)) {
    const machine = String(r.machine),
      device = byMachine.get(machine);
    if (!device) continue;
    const key = `${machine}/${r.session}`,
      space = spaceIds.has(String(r.space)) ? String(r.space) : null;
    const direct = levels.get(key);
    let access = device.access;
    if (direct && access !== 'owner' && (!access || rank(direct) > rank(access))) access = direct;
    if (!access && space) access = 'view';
    if (!access) continue;
    const { refused, asks, ...entry }: SessionEntry & { refused?: string[] } = JSON.parse(
      String(r.value),
    );
    if (refused?.includes(me)) continue;
    const directAgent = strongest(agentLevels.get(machine), agentLevels.get(key));
    const agents =
      device.owner === me
        ? 'owner'
        : strongest(directAgent, space ? agentLevels.get(`space:${space}`) : undefined);
    visible.add(device.owner);
    sessions.push({
      ...entry,
      // A 0 is passed on: it says that nothing is asked of the owner.
      ...(access !== 'view' && asks !== undefined && { asks }),
      machine,
      space,
      access,
      ...(agents && { agents }),
      ...(!device.access && { machineName: device.name, online: device.online }),
    });
    addresses.add(key);
  }
  const omittedSessions = Math.max(0, sessions.length - 10000);
  if (omittedSessions) {
    sessions.sort(
      (a, b) =>
        Number(a.state === 'ended') - Number(b.state === 'ended') ||
        b.lastActivity - a.lastActivity,
    );
    const counts = new Map<string, number>();
    const order = new Map<(typeof sessions)[number], number>();
    for (const session of sessions) {
      const owner = byMachine.get(session.machine)?.owner ?? me;
      const position = counts.get(owner) ?? 0;
      order.set(session, owner === me ? -1 : position);
      counts.set(owner, position + 1);
    }
    sessions.sort(
      (a, b) =>
        Number(a.state === 'ended') - Number(b.state === 'ended') ||
        (order.get(a) ?? 0) - (order.get(b) ?? 0),
    );
    for (const s of sessions.splice(10000)) addresses.delete(`${s.machine}/${s.session}`);
  }
  const seen = (a: SessionAddress) => addresses.has(`${a.machine}/${a.session}`);
  for (const entry of sessions) {
    if (entry.openedBy && !seen(entry.openedBy)) entry.openedBy = null;
    if (entry.controller && !visible.has(entry.controller)) entry.controller = null;
  }
  for (const id of visible) {
    const row = db
      .prepare(
        'SELECT name,email,picture,(SELECT max(seen) FROM devices WHERE person=? AND revoked=0) AS lastSeen FROM persons WHERE id=?',
      )
      .get(id, id);
    if (row)
      people.push({
        id,
        name: String(row.name),
        email: String(row.email),
        picture: row.picture?.toString(),
        lastSeen: Number(row.lastSeen ?? 0),
        roles: roles.get(id) ?? [],
      });
  }
  const connections = edges.filter((c) => seen(c.from) && seen(c.to));
  return {
    me,
    ...(omittedSessions ? { omittedSessions } : {}),
    revision: directoryRevision(ctx),
    people: people.slice(0, 1000),
    networks: networks.slice(0, 100),
    machines: machines.slice(0, 1000),
    spaces: spaces.slice(0, 1000),
    sessions,
    connections: connections.slice(0, 20000),
  };
}

type Named = { id: string };
function delta<T>(previous: T[], next: T[], key: (item: T) => string) {
  const old = new Map(previous.map((item) => [key(item), item]));
  const changed = next.filter((item) => {
    const id = key(item),
      value = old.get(id);
    old.delete(id);
    return JSON.stringify(value) !== JSON.stringify(item);
  });
  return { changed, removed: [...old.values()] };
}
export function changes(before: Directory, after: Directory) {
  const id = (r: Named) => r.id;
  const machines = delta(before.machines, after.machines, id);
  const people = delta(before.people, after.people, id);
  const spaces = delta(before.spaces, after.spaces, id);
  const networks = delta(before.networks, after.networks, id);
  const sessions = delta(before.sessions, after.sessions, (r) => `${r.machine}/${r.session}`);
  return {
    t: 'directory' as const,
    from: before.revision,
    to: after.revision,
    changed: {
      machines: machines.changed,
      people: people.changed,
      spaces: spaces.changed,
      networks: networks.changed,
      sessions: sessions.changed,
      ...(JSON.stringify(before.connections) === JSON.stringify(after.connections)
        ? {}
        : { connections: after.connections }),
    },
    removed: {
      machines: machines.removed.map(id),
      people: people.removed.map(id),
      spaces: spaces.removed.map(id),
      networks: networks.removed.map(id),
      sessions: sessions.removed.map(({ machine, session }) => ({ machine, session })),
    },
  };
}
