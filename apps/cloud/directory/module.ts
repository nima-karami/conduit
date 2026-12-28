import { reportFault } from '../fault';
import type { Signer } from '../identity/devices';
import { check, routes } from '../identity/sessions';
import type { CloudContext, CloudModule } from '../module';
import type { createNetworkRelay } from '../relay';
import { heartbeat } from './heartbeat';
import { createMachineFacts } from './machine-facts';
import { revision, snapshot } from './snapshots';
import { changes, directoryRevision, view } from './view';

type Relay = Awaited<ReturnType<typeof createNetworkRelay>>;
const schema = `
CREATE TABLE reports(machine TEXT PRIMARY KEY REFERENCES devices ON DELETE CASCADE,report TEXT,sessions TEXT,connections TEXT,at INTEGER);
CREATE TABLE presence(machine TEXT PRIMARY KEY REFERENCES devices ON DELETE CASCADE,at INTEGER,remote INTEGER,info TEXT,connections TEXT,online INTEGER);
CREATE TABLE live_sessions(machine TEXT REFERENCES devices ON DELETE CASCADE,session TEXT,value TEXT,PRIMARY KEY(machine,session));
CREATE TABLE directory_revision(value INTEGER);
INSERT INTO directory_revision VALUES(1);
CREATE TRIGGER prune_session_invites AFTER DELETE ON live_sessions BEGIN
 UPDATE invites SET shares=(SELECT json_group_array(json(value)) FROM json_each(shares)
 WHERE json_extract(value,'$.on.machine') IS NOT old.machine OR json_extract(value,'$.on.session') IS NOT old.session)
 WHERE author=(SELECT person FROM devices WHERE id=old.machine);
END;
CREATE TABLE revoked_devices(id TEXT PRIMARY KEY,until INTEGER);
CREATE TRIGGER revoke_snapshot AFTER UPDATE OF revoked ON devices WHEN new.revoked=1 BEGIN
 INSERT OR REPLACE INTO revoked_devices VALUES(new.id,network_clock()+86400000);
 DELETE FROM presence WHERE machine=new.id;
 DELETE FROM live_sessions WHERE machine=new.id;
END;
CREATE TRIGGER removed_snapshot AFTER DELETE ON devices WHEN old.revoked=0 BEGIN
 INSERT OR REPLACE INTO revoked_devices VALUES(old.id,network_clock()+86400000);
END;
`;
// An outer UPSERT overrides OR IGNORE in a trigger. An explicit DO NOTHING
// also protects the queue when one grant insert becomes an update.
function mark(source: string) {
  return `INSERT INTO access_dirty SELECT * FROM (${source}) WHERE true ON CONFLICT DO NOTHING`;
}
const dirtyChanges = ['INSERT', 'DELETE', 'UPDATE']
  .flatMap((action) =>
    ['grants', 'assigned', 'space_people', 'devices'].map((table) => {
      const row = action === 'DELETE' ? 'old' : 'new';
      const source =
        table === 'grants'
          ? `SELECT coalesce(json_extract(${row}.resource,'$.machine'),json_extract(${row}.resource,'$.id')) UNION SELECT machine FROM assigned WHERE space=json_extract(${row}.resource,'$.id')`
          : table === 'assigned'
            ? `SELECT ${row}.machine`
            : table === 'space_people'
              ? `SELECT machine FROM assigned WHERE space=${row}.space`
              : `SELECT machine FROM engine_paths WHERE person=${row}.person`;
      return `DROP TRIGGER IF EXISTS dirty_${action}_${table};
    CREATE TRIGGER dirty_${action}_${table} BEFORE ${action === 'UPDATE' && table === 'devices' ? 'UPDATE OF revoked,sign' : action} ON ${table} BEGIN ${mark(source)}; END;`;
    }),
  )
  .join('\n');
const scoped = `
ALTER TABLE revoked_devices ADD COLUMN person TEXT;
UPDATE revoked_devices SET person=(SELECT person FROM devices WHERE devices.id=revoked_devices.id);
CREATE TABLE access_dirty(machine TEXT);
${dirtyChanges}
CREATE TABLE directory_dirty(machine TEXT PRIMARY KEY);
CREATE TRIGGER offline_dirty AFTER UPDATE OF online ON presence WHEN new.online<>old.online BEGIN INSERT OR IGNORE INTO directory_dirty VALUES(new.machine); END;
CREATE TABLE past_paths(machine TEXT,person TEXT,until INTEGER,PRIMARY KEY(machine,person));
CREATE VIEW engine_paths AS
 SELECT id machine,person FROM devices WHERE kind='engine'
 UNION ALL SELECT coalesce(json_extract(resource,'$.machine'),json_extract(resource,'$.id')),recipient FROM grants WHERE json_extract(resource,'$.kind')<>'space'
 UNION ALL SELECT machine,person FROM assigned JOIN space_people USING(space)
 UNION ALL SELECT machine,owner FROM assigned JOIN spaces ON space=id;
CREATE TRIGGER remember_grant BEFORE DELETE ON grants BEGIN
 INSERT OR REPLACE INTO past_paths SELECT coalesce(json_extract(old.resource,'$.machine'),json_extract(old.resource,'$.id')),old.recipient,network_clock()+86400000 WHERE json_extract(old.resource,'$.kind')<>'space';
END;
CREATE TRIGGER remember_space BEFORE DELETE ON space_people BEGIN
 INSERT OR REPLACE INTO past_paths SELECT machine,old.person,network_clock()+86400000 FROM assigned WHERE space=old.space;
END;
CREATE TRIGGER remember_assignment BEFORE DELETE ON assigned BEGIN
 INSERT OR REPLACE INTO past_paths SELECT old.machine,person,network_clock()+86400000 FROM space_people WHERE space=old.space;
 INSERT OR REPLACE INTO past_paths SELECT old.machine,owner,network_clock()+86400000 FROM spaces WHERE id=old.space;
END;
DROP TRIGGER revoke_snapshot;
DROP TRIGGER removed_snapshot;
CREATE TRIGGER revoke_snapshot AFTER UPDATE OF revoked ON devices WHEN new.revoked=1 BEGIN
 INSERT OR REPLACE INTO revoked_devices VALUES(new.id,network_clock()+86400000,new.person);
 DELETE FROM presence WHERE machine=new.id;
 DELETE FROM live_sessions WHERE machine=new.id;
END;
CREATE TRIGGER removed_snapshot AFTER DELETE ON devices WHEN old.revoked=0 BEGIN
 INSERT OR REPLACE INTO revoked_devices VALUES(old.id,network_clock()+86400000,old.person);
END;
`;
// An engine needs the membership before it starts the first session in a space.
const ownerChanges = ['INSERT', 'DELETE', 'UPDATE']
  .flatMap((action) => {
    const row = action === 'DELETE' ? 'old' : 'new';
    return ['spaces', 'space_people', 'grants'].map((table) => {
      const space = table === 'grants' ? `json_extract(${row}.resource,'$.id')` : `${row}.space`;
      const owner =
        table === 'spaces' ? `${row}.owner` : `(SELECT owner FROM spaces WHERE id=${space})`;
      const when = table === 'grants' ? `WHEN json_extract(${row}.resource,'$.kind')='space'` : '';
      return `DROP TRIGGER IF EXISTS owner_${action}_${table};
    CREATE TRIGGER owner_${action}_${table} BEFORE ${action} ON ${table} ${when} BEGIN
    ${mark(`SELECT id FROM devices WHERE kind='engine' AND revoked=0 AND person=${owner}`)};
    END;`;
    });
  })
  .join('\n');
// Reinstall the original owner triggers so existing databases ignore duplicate marks too.
const indexedMarks = `
CREATE INDEX devices_person ON devices(person);
DELETE FROM access_dirty WHERE rowid NOT IN (SELECT min(rowid) FROM access_dirty GROUP BY machine);
CREATE UNIQUE INDEX access_dirty_machine ON access_dirty(machine);
${dirtyChanges}
${ownerChanges}
${['INSERT', 'UPDATE', 'DELETE']
  .map((action) => {
    const row = action === 'DELETE' ? 'old' : 'new';
    return `CREATE TRIGGER owner_${action}_members BEFORE ${action} ON members
    WHEN EXISTS(SELECT 1 FROM spaces WHERE network=${row}.network AND owner=${row}.person) BEGIN
    ${mark(`SELECT id FROM devices WHERE kind='engine' AND revoked=0 AND person=${row}.person`)};
    END;`;
  })
  .join('\n')}
`;
export function createDirectoryModule(
  ctx: CloudContext,
  options: {
    signer: Signer;
    origin: string;
    relay: () => Relay;
    canRoute: (from: string, to: string) => boolean;
  },
): CloudModule {
  const { db } = ctx,
    { signer, origin, relay, canRoute } = options;
  db.function('network_clock', ctx.clock);
  const facts = createMachineFacts(ctx);
  let access = 0,
    directory = 0;
  const previous = new Map<string, ReturnType<typeof view>>();
  function refresh() {
    const next = revision(ctx),
      to = directoryRevision(ctx);
    const transport = relay();
    if (next !== access || directory !== to) {
      const devices = new Set(transport.devices());
      const dirty = db
        .prepare('DELETE FROM directory_dirty RETURNING machine')
        .all()
        .map((r) => String(r.machine));
      const who = db.prepare('SELECT person,kind FROM devices WHERE id=?');
      const affected = db.prepare(`SELECT 1 FROM engine_paths WHERE machine=? AND person=?`);

      for (const device of previous.keys()) if (!devices.has(device)) previous.delete(device);
      const readers = new Map<string, ReturnType<typeof view>>();
      for (const device of devices) {
        const before = previous.get(device);
        const owner = who.get(device);
        if (!owner) continue;
        if (
          next === access &&
          dirty.length &&
          !dirty.some(
            (id) => affected.get(id, owner.person) || before?.machines.some((m) => m.id === id),
          )
        )
          continue;
        if (
          next !== access &&
          owner.kind === 'engine' &&
          db.prepare('SELECT 1 FROM access_dirty WHERE machine=?').get(device)
        )
          ctx.notify(device, { t: 'access', revision: next });
        if (!before) continue;
        const after = readers.get(before.me) ?? view(ctx, before.me);
        readers.set(before.me, after);
        const patch = changes(before, after);
        if (!Object.values(patch.changed).some((items) => items.length)) {
          if (
            !Object.values(patch.removed).some((items) => items.length) &&
            patch.changed.connections === undefined
          )
            continue;
        }
        if (next !== access && owner.kind !== 'engine')
          ctx.notify(device, { t: 'access', revision: next });
        previous.set(device, after);
        for (const machine of patch.changed.machines) {
          if (machine.access === 'locked') continue;
          const old = before.machines.find((m) => m.id === machine.id);
          if (old && old.access !== 'locked' && old.online !== machine.online)
            ctx.notify(device, {
              t: 'presence',
              machine: machine.id,
              online: machine.online,
              at: ctx.clock(),
            });
        }
        if (
          before.omittedSessions === after.omittedSessions &&
          Buffer.byteLength(JSON.stringify(patch)) < 960 * 1024
        ) {
          ctx.notify(device, patch);
          continue;
        }
        // A patch too large for one frame needs a fresh view.
        ctx.notify(device, {
          t: 'directory',
          from: 0,
          to,
          changed: {},
          removed: { machines: [], people: [], sessions: [], spaces: [], networks: [] },
        });
      }
      db.exec('DELETE FROM access_dirty');
      access = next;
      directory = to;
    }
    transport.recheck();
  }
  function expire(now: number) {
    if (
      db.prepare('UPDATE presence SET online=0 WHERE online=1 AND at<=?').run(now - 45000).changes
    )
      db.exec('UPDATE directory_revision SET value=value+1');
  }
  function announce() {
    try {
      if (access !== revision(ctx) || directory !== directoryRevision(ctx)) refresh();
    } catch (error) {
      reportFault('directory', error);
    }
  }
  return {
    migrations: [
      { name: 'directory', sql: schema },
      { name: 'scoped-paths', sql: scoped },
      { name: 'space-owner-access', sql: ownerChanges },
      { name: 'indexed-access-marks', sql: indexedMarks },
    ],
    register(app) {
      facts.register(app);
      const route = routes(app, ctx);
      route('GET directory', ({ person, caller }) => {
        // This read becomes what the device's next change is compared with. The device's other
        // readers have not seen it, so they must hear first of what it already contains.
        expire(ctx.clock());
        announce();
        const result = view(ctx, person);
        if (caller.device && relay().epoch(caller.device)) previous.set(caller.device, result);
        return result;
      });
      route('GET peers/:id', ({ caller, params }) => {
        check(caller.device);
        const row = db
          .prepare('SELECT certificate,revoked,person FROM devices WHERE id=?')
          .get(params.id);
        check(
          row?.certificate &&
            (canRoute(caller.device, params.id) ||
              (row.revoked &&
                (row.person === caller.person ||
                  db
                    .prepare('SELECT 1 FROM past_paths WHERE machine=? AND person=? AND until>?')
                    .get(params.id, caller.person, ctx.clock())))),
        );
        return {
          certificate: row.certificate,
          revoked: !!row.revoked,
          ...relay().location(params.id),
        };
      });
      route('POST heartbeat', async ({ caller, person, body }) => {
        check(caller.device);
        heartbeat(ctx, caller.device, person, body);
        if (body.last && !body.machine.remoteAccess) facts.forget(caller.device);
        return { snapshot: await snapshot(ctx, signer, origin, caller.device, person) };
      });
      app.addHook('onResponse', async () => announce());
    },
    tick(now) {
      facts.tick(now);
      db.prepare('DELETE FROM reports WHERE at<=?').run(now - 60000);
      db.prepare('DELETE FROM past_paths WHERE until<=?').run(now);
      db.prepare('DELETE FROM revoked_devices WHERE until<=?').run(now);
      expire(now);
      refresh();
    },
    async close() {},
  };
}
