import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { networkTransaction } from '@conduit/node-support/database';
import { reportFault } from '../fault';
import { ensureHome } from '../identity/accounts';
import { suspendedSchema } from '../people/suspended';

const tables = [
  {
    table: 'roles',
    key: 'id',
    fields: 'network,value',
    requires: 'EXISTS(SELECT 1 FROM networks WHERE id=?2)',
  },
  {
    table: 'members',
    key: 'network,person',
    fields: 'role',
    requires:
      'EXISTS(SELECT 1 FROM roles WHERE id=?3 AND network=?1) AND EXISTS(SELECT 1 FROM persons WHERE id=?2)',
  },
  {
    table: 'assigned',
    key: 'machine,session',
    fields: 'space',
    requires:
      'EXISTS(SELECT 1 FROM spaces WHERE id=?3) AND EXISTS(SELECT 1 FROM devices WHERE id=?1 AND revoked=0)',
  },
  {
    table: 'brought',
    key: 'network,machine',
    fields: 'person',
    requires:
      'EXISTS(SELECT 1 FROM members WHERE network=?1 AND person=?3) AND EXISTS(SELECT 1 FROM devices WHERE id=?2 AND revoked=0)',
  },
  {
    table: 'space_people',
    key: 'space,person',
    fields: '',
    requires:
      'EXISTS(SELECT 1 FROM spaces s JOIN members m USING(network) WHERE s.id=?1 AND m.person=?2)',
  },
  {
    table: 'grants',
    key: 'id',
    fields: 'network,author,recipient,resource,level,agents,at',
    requires:
      'EXISTS(SELECT 1 FROM members WHERE network=?2 AND person=?3) AND EXISTS(SELECT 1 FROM members WHERE network=?2 AND person=?4)',
  },
];
const highWater = `INSERT INTO removal_log(kind,item) VALUES('revision',CAST(? AS INTEGER)) ON CONFLICT(kind) WHERE kind='revision' DO UPDATE SET item=max(CAST(item AS INTEGER),CAST(excluded.item AS INTEGER))`;
// Cloud transactions use BEGIN IMMEDIATE. Flush their intents before SQLite
// can commit the receipts. Autocommit statements still sync in the trigger.
export class RecoveryDatabase extends DatabaseSync {
  batch?: { entries: [SQLInputValue, string][]; revision?: SQLInputValue };
  flush?: (batch: NonNullable<RecoveryDatabase['batch']>) => void;
  override exec(sql: string) {
    if (sql === 'COMMIT' && this.batch) this.flush?.(this.batch);
    super.exec(sql);
    if (sql === 'BEGIN IMMEDIATE') this.batch = { entries: [] };
    else if (!this.isTransaction) this.batch = undefined;
  }
}
export function trackRemovals(db: RecoveryDatabase, path: string) {
  const log = new DatabaseSync(path);
  chmodSync(path, 0o600);
  log.exec(`PRAGMA secure_delete=ON; PRAGMA busy_timeout=250; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS removal_log(seq INTEGER PRIMARY KEY,kind TEXT,item TEXT,person TEXT);
 UPDATE removal_log SET kind='obsolete' WHERE kind='marker' AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE name='high_water');
 DELETE FROM removal_log WHERE kind='revision' AND seq<>(SELECT seq FROM removal_log WHERE kind='revision' ORDER BY CAST(item AS INTEGER) DESC LIMIT 1);
 CREATE UNIQUE INDEX IF NOT EXISTS high_water ON removal_log(kind) WHERE kind='revision';
 CREATE INDEX IF NOT EXISTS pending_writes ON removal_log(kind) WHERE kind='pending';`);
  db.exec(`CREATE TABLE IF NOT EXISTS backup_marker(id TEXT);
 CREATE TABLE IF NOT EXISTS recovery_receipts(id TEXT PRIMARY KEY);`);
  // Only a committed receipt can authorize a later grant.
  let scheduled = false;
  function settle() {
    if (!log.isOpen || db.isTransaction) return;
    const pending = log.prepare("SELECT seq,person FROM removal_log WHERE kind='pending'").all();
    if (pending.length) {
      const committed = db.prepare('SELECT 1 FROM recovery_receipts WHERE id=?');
      networkTransaction(log, () => {
        for (const row of pending) {
          if (committed.get(row.person))
            log
              .prepare("UPDATE removal_log SET kind='decision',person=NULL WHERE seq=?")
              .run(row.seq);
          else log.prepare('DELETE FROM removal_log WHERE seq=?').run(row.seq);
        }
      });
    }
    db.exec('DELETE FROM recovery_receipts');
  }
  settle();
  const access = () => Number(db.prepare('SELECT access FROM revisions').get()?.access);
  log.exec("DELETE FROM removal_log WHERE kind='preparing'");
  if (
    access() >
    Number(log.prepare("SELECT item FROM removal_log WHERE kind='revision'").get()?.item ?? -1)
  )
    log.exec("DELETE FROM removal_log WHERE kind='marker'");
  prune(log);
  let enabled = !!log.prepare("SELECT 1 FROM removal_log WHERE kind='marker'").get();
  if (!enabled) db.exec('DELETE FROM backup_marker');
  const record = log.prepare("INSERT INTO removal_log(kind,item,person) VALUES('pending',?,?)");
  const revision = log.prepare(highWater);
  function retrySettlement() {
    if (!log.isOpen) return;
    try {
      if (!db.isTransaction) {
        settle();
        scheduled = false;
        return;
      }
    } catch (error) {
      reportFault('recovery', error);
    }
    setTimeout(retrySettlement, 500).unref();
  }
  db.flush = ({ entries, revision: value }) => {
    if (!entries.length && value === undefined) return;
    networkTransaction(log, () => {
      for (const [item, id] of entries) record.run(item, id);
      if (value !== undefined) revision.run(value);
    });
  };
  db.function('remember_revision', (value) => {
    if (enabled) {
      if (db.batch) db.batch.revision = value;
      else revision.run(value);
    }
    return null;
  });
  db.function('remember_access', (item) => {
    if (!enabled) return null;
    const id = randomUUID();
    if (db.batch) db.batch.entries.push([item, id]);
    else record.run(item, id);
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(retrySettlement);
    }
    return id;
  });
  function trigger(name: string, event: string, values: string) {
    db.exec(`CREATE TEMP TRIGGER log_${name} AFTER ${event} BEGIN
 INSERT INTO recovery_receipts SELECT remember_access(json_array('${name}',${values})) WHERE EXISTS(SELECT 1 FROM backup_marker);
 END;`);
  }
  db.exec(
    `CREATE TEMP TRIGGER remember_revision AFTER UPDATE ON main.revisions BEGIN SELECT remember_revision(new.access); END;`,
  );
  for (const { table, key, fields } of tables) {
    const columns = [key, fields].filter(Boolean).join(',').split(',');
    for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
      const values =
        op === 'DELETE'
          ? key.split(',').map((k) => `old.${k}`)
          : columns.map((k) =>
              k === 'value' || k === 'resource' ? `substr(new.${k},1)` : `new.${k}`,
            );
      trigger(`${table}_${op}`, `${op} ON main.${table}`, values.join(','));
    }
  }
  for (const table of ['networks', 'persons', 'passkeys', 'spaces', 'mail', 'devices'])
    trigger(table, `DELETE ON main.${table}`, 'old.id');
  trigger('spaces_owner', 'UPDATE OF owner ON main.spaces', 'old.id,new.owner');
  trigger(
    'suspended_members_UPDATE',
    'UPDATE OF role ON main.suspended_members',
    'new.network,new.person,new.role',
  );
  trigger('suspended_members_DELETE', 'DELETE ON main.suspended_members', 'old.network,old.person');
  // SQLite may hand a subquery's JSON on as text, so json() marks it again.
  trigger(
    'networks_owner',
    'UPDATE OF owner ON main.networks',
    `old.id,new.owner,
    (SELECT json_object('name',name,'email',email,'picture',picture,
    'providers',json((SELECT json_group_array(json_array(provider,subject)) FROM providers WHERE person=new.owner)),
    'role',(SELECT role FROM members WHERE network=old.id AND person=new.owner)) FROM persons WHERE id=new.owner)`,
  );
  trigger(
    'revoked',
    'UPDATE OF revoked,sign ON main.devices WHEN new.revoked=1 OR old.sign IS NOT new.sign',
    'old.id',
  );
  trigger('acked', "UPDATE OF state ON main.mail WHEN new.state='acked'", 'old.id');
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='library_records'").get()) {
    trigger(
      'erase',
      "INSERT ON main.library_records WHEN new.category='erasure'",
      'new.network,new.data',
    );
    // A collection says who may read, so it is replayed like a grant. The other categories are
    // history that must stay at the instant of the backup's repository.
    for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
      const row = op === 'DELETE' ? 'old' : 'new';
      trigger(
        `collections_${op}`,
        `${op} ON main.library_records WHEN ${row}.category='collection'`,
        `${row}.network,${row}.key${op === 'DELETE' ? '' : ',new.data'}`,
      );
    }
  }
  function retire(id: string) {
    settle();
    forget(log, id);
    if (!log.prepare("SELECT 1 FROM removal_log WHERE kind IN ('marker','preparing')").get()) {
      enabled = false;
      db.exec('DELETE FROM backup_marker');
    }
  }
  return {
    mark() {
      settle();
      const id = randomUUID();
      networkTransaction(log, () => {
        revision.run(access());
        log.prepare("INSERT INTO removal_log(kind,item) VALUES('preparing',?)").run(id);
      });
      enabled = true;
      networkTransaction(db, () => {
        db.exec('DELETE FROM backup_marker');
        db.prepare('INSERT INTO backup_marker VALUES(?)').run(id);
      });
      return id;
    },
    publish(id: string) {
      log.prepare("UPDATE removal_log SET kind='marker' WHERE item=? AND kind='preparing'").run(id);
    },
    forget: retire,
    forgetBackup(source: string) {
      const snapshot = new DatabaseSync(join(source, 'cloud.sqlite'), { readOnly: true });
      try {
        retire(String(snapshot.prepare('SELECT id FROM backup_marker').get()?.id));
      } finally {
        snapshot.close();
      }
    },
    close() {
      try {
        settle();
      } finally {
        log.close();
      }
    },
  };
}
function prune(log: DatabaseSync) {
  log.exec(
    "DELETE FROM removal_log WHERE kind NOT IN ('revision','pending') AND seq<coalesce((SELECT min(seq) FROM removal_log WHERE kind IN ('marker','preparing')),9223372036854775807)",
  );
}
function forget(log: DatabaseSync, id: string) {
  networkTransaction(log, () => {
    if (
      !log
        .prepare("DELETE FROM removal_log WHERE kind IN ('marker','preparing') AND item=?")
        .run(id).changes
    )
      throw Error('Unknown backup');
    prune(log);
  });
}
function suspendChanged(db: DatabaseSync, kind: string, args: SQLInputValue[]) {
  const byRole = kind === 'roles_UPDATE';
  const where = byRole ? 'm.role=?' : 'm.network=? AND m.person=?';
  const values = byRole ? [args[0]] : args.slice(0, 2);
  db.prepare(
    `INSERT OR REPLACE INTO suspended_members SELECT m.* FROM members m JOIN networks n ON m.network=n.id WHERE m.person<>n.owner AND ${where}`,
  ).run(...values);
  db.prepare(
    `DELETE FROM members AS m WHERE ${where} AND m.person<>(SELECT owner FROM networks WHERE id=m.network)`,
  ).run(...values);
}
function suspend(db: DatabaseSync, network: SQLInputValue) {
  db.prepare(
    'INSERT OR REPLACE INTO suspended_members SELECT m.* FROM members m JOIN networks n ON m.network=n.id WHERE m.person<>n.owner AND m.network=?',
  ).run(network);
  db.prepare(
    'DELETE FROM members WHERE network=? AND person<>(SELECT owner FROM networks WHERE id=?)',
  ).run(network, network);
  db.prepare('DELETE FROM grants WHERE network=?').run(network);
}
function unshare(db: DatabaseSync, ...only: SQLInputValue[]) {
  db.prepare(
    `UPDATE library_records SET data=json_set(data,'$.people',json('[]'),'$.spaces',json('[]'),'$.agentRoles',json('[]'))
     WHERE category='collection'${only.length ? ' AND network=? AND key=?' : ''}`,
  ).run(...only);
}
// Removals that reached a collection by another road, such as a suspended membership.
function dropDeparted(db: DatabaseSync) {
  db.exec(`UPDATE library_records AS c SET data=json_set(data,
    '$.people',json((SELECT json_group_array(json(p.value)) FROM json_each(c.data,'$.people') p
      WHERE EXISTS(SELECT 1 FROM members m WHERE m.network=c.network AND m.person=json_extract(p.value,'$.id')))),
    '$.spaces',json((SELECT json_group_array(s.value) FROM json_each(c.data,'$.spaces') s
      WHERE EXISTS(SELECT 1 FROM spaces x WHERE x.id=s.value AND x.network=c.network))))
    WHERE category='collection'`);
}
function replay(db: DatabaseSync, kind: string, values: SQLInputValue[]) {
  if (kind === 'collections_DELETE') {
    db.prepare(
      "DELETE FROM library_records WHERE network=? AND category='collection' AND key=?",
    ).run(...values);
    return;
  }
  if (kind.startsWith('collections_')) {
    db.prepare(
      `INSERT INTO library_records(network,category,key,data) SELECT ?1,'collection',?2,?3
       WHERE EXISTS(SELECT 1 FROM networks WHERE id=?1)
       ON CONFLICT(network,category,key) DO UPDATE SET data=excluded.data`,
    ).run(Object.fromEntries(values.map((v, i) => [`?${i + 1}`, v])));
    return;
  }
  for (const { table, key, fields, requires } of tables) {
    if (!kind.startsWith(`${table}_`)) continue;
    // A role deletion cascades to its members. Built-in roles are immutable.
    if (
      table === 'roles' &&
      db
        .prepare("SELECT 1 FROM roles WHERE id=? AND json_extract(value,'$.builtIn')")
        .get(values[0])
    )
      return;
    const keys = key.split(',');
    const remove = () => {
      if (
        table === 'roles' &&
        db
          .prepare(
            'SELECT 1 FROM members m JOIN networks n ON n.id=m.network AND n.owner=m.person WHERE m.role=?',
          )
          .get(values[0])
      )
        return;
      if (
        table === 'members' &&
        db.prepare('SELECT 1 FROM networks WHERE id=? AND owner=?').get(values[0], values[1])
      )
        return;
      db.prepare(`DELETE FROM ${table} WHERE ${keys.map((k) => `${k}=?`).join(' AND ')}`).run(
        ...values.slice(0, keys.length),
      );
    };
    if (kind === `${table}_DELETE`) {
      if (table === 'members')
        db.prepare('DELETE FROM suspended_members WHERE network=? AND person=?').run(
          values[0],
          values[1],
        );
      remove();
      return;
    }
    const args = Object.fromEntries(values.map((v, i) => [`?${i + 1}`, v]));
    const columns = [key, fields].filter(Boolean).join(',');
    const action = fields
      ? `UPDATE SET ${fields
          .split(',')
          .map((f) => `${f}=excluded.${f}`)
          .join(',')}`
      : 'NOTHING';
    if (
      !db
        .prepare(
          `INSERT INTO ${table}(${columns}) SELECT ${Object.keys(args).join(',')} WHERE ${requires} ON CONFLICT(${key}) DO ${action}`,
        )
        .run(args).changes &&
      fields
    )
      remove();
    return;
  }
  if (kind === 'suspended_members_UPDATE') {
    db.prepare(
      'UPDATE suspended_members SET role=? WHERE network=? AND person=? AND EXISTS(SELECT 1 FROM roles WHERE id=? AND network=?)',
    ).run(values[2], values[0], values[1], values[2], values[0]);
  } else if (kind === 'suspended_members_DELETE') {
    db.prepare('DELETE FROM suspended_members WHERE network=? AND person=?').run(
      values[0],
      values[1],
    );
  } else if (kind === 'networks_owner') {
    const [network, owner, raw] = values;
    if (!db.prepare('SELECT 1 FROM networks WHERE id=?').get(network)) return;
    if (raw) {
      const identity = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const { name, email, picture, providers, role } = identity as {
        name: string;
        email: string | null;
        picture: string | null;
        providers: string[][];
        role: string;
      };
      db.prepare('INSERT OR IGNORE INTO persons(id,name,email,picture) VALUES(?,?,?,?)').run(
        owner,
        name,
        email,
        picture,
      );
      if (db.prepare('SELECT 1 FROM persons WHERE id=?').get(owner)) {
        for (const [provider, subject] of providers)
          db.prepare('INSERT OR IGNORE INTO providers VALUES(?,?,?)').run(provider, subject, owner);
        replay(db, 'members_INSERT', [network, owner, role]);
      }
    }
    if (db.prepare('SELECT 1 FROM members WHERE network=? AND person=?').get(network, owner))
      db.prepare('UPDATE networks SET owner=? WHERE id=?').run(owner, network);
    else suspend(db, network);
  } else if (kind === 'spaces_owner') {
    if (db.prepare('SELECT 1 FROM persons WHERE id=?').get(values[1]))
      db.prepare('UPDATE spaces SET owner=? WHERE id=?').run(values[1], values[0]);
    else db.prepare('DELETE FROM spaces WHERE id=?').run(values[0]);
  } else if (kind === 'revoked' || kind === 'devices')
    db.prepare('UPDATE devices SET revoked=1 WHERE id=? AND revoked=0').run(values[0]);
  else if (kind === 'acked') db.prepare('DELETE FROM mail WHERE id=?').run(values[0]);
  else if (['persons', 'passkeys', 'networks', 'spaces', 'mail'].includes(kind))
    db.prepare(`DELETE FROM ${kind} WHERE id=?`).run(values[0]);
  else throw Error('Unknown recovery entry');
}
export function invalidate(db: DatabaseSync, log?: string) {
  db.function('network_clock', () => Date.now());
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;${suspendedSchema}`);
  const erasures: { network: string; data: string }[] = [];
  const deletedNetworks = new Set<string>();
  const report = { applied: 0, skipped: 0 };
  let start = 0;
  if (log && existsSync(log) && statSync(log).size) {
    db.prepare('ATTACH DATABASE ? AS recovery').run(log);
    if (
      db.prepare("SELECT 1 FROM sqlite_master WHERE name='backup_marker'").get() &&
      db.prepare("SELECT 1 FROM recovery.sqlite_master WHERE name='high_water'").get()
    )
      start = Number(
        db
          .prepare(
            "SELECT seq FROM recovery.removal_log JOIN backup_marker ON item=id WHERE kind='marker'",
          )
          .get()?.seq ?? 0,
      );
  }
  networkTransaction(db, () => {
    db.exec(
      'DELETE FROM sessions; DELETE FROM challenges; DELETE FROM flows; DELETE FROM joins; DELETE FROM desktop; DELETE FROM transfers; DELETE FROM invites; DELETE FROM requests; DELETE FROM reports; UPDATE presence SET online=0;',
    );
    let high = Number(db.prepare('SELECT access FROM revisions').get()?.access);
    if (start) {
      for (const row of db
        .prepare(
          "SELECT kind,item FROM recovery.removal_log WHERE seq>? AND kind IN ('decision','pending','unresolved') ORDER BY seq",
        )
        .iterate(start)) {
        let [kind, ...args] = JSON.parse(String(row.item));
        if (row.kind !== 'decision') {
          if (kind === 'collections_INSERT' || kind === 'collections_UPDATE') {
            unshare(db, args[0], args[1]);
            report.skipped++;
            continue;
          }
          if (kind.endsWith('_INSERT')) {
            report.skipped++;
            continue;
          }
          if (kind === 'members_UPDATE' || kind === 'roles_UPDATE') {
            suspendChanged(db, kind, args);
            report.applied++;
            continue;
          }
          if (kind === 'networks_owner') {
            suspend(db, args[0]);
            report.skipped++;
            continue;
          }
          if (kind === 'spaces_owner') kind = 'spaces';
          if (kind.endsWith('_UPDATE')) kind = kind.replace(/_UPDATE$/, '_DELETE');
          report.applied++;
        }
        if (kind === 'networks') deletedNetworks.add(args[0]);

        if (kind === 'erase') erasures.push({ network: args[0], data: args[1] });
        else replay(db, kind, args);
      }
      // A restored database has no live receipts for these entries. Preserve
      // their conservative interpretation for subsequent restores.
      db.prepare(
        "UPDATE recovery.removal_log SET kind='unresolved',person=NULL WHERE seq>? AND kind='pending'",
      ).run(start);
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='library_records'").get()) {
        for (const network of deletedNetworks)
          db.prepare('DELETE FROM library_records WHERE network=?').run(network);
      }
      for (const { id } of db
        .prepare(
          'SELECT id FROM persons WHERE NOT EXISTS(SELECT 1 FROM homes h JOIN networks n ON h.network=n.id WHERE h.person=persons.id AND n.owner=persons.id)',
        )
        .all())
        ensureHome({ db }, String(id));
      high = Math.max(
        high,
        Number(
          db.prepare("SELECT item FROM recovery.removal_log WHERE kind='revision'").get()?.item ??
            0,
        ),
      );
    } else {
      db.exec(`DELETE FROM mail; DELETE FROM grants; DELETE FROM space_people; DELETE FROM assigned; DELETE FROM brought; DELETE FROM passkeys; UPDATE devices SET revoked=1 WHERE revoked=0;
 INSERT OR REPLACE INTO suspended_members SELECT m.* FROM members m JOIN networks n ON m.network=n.id WHERE m.person<>n.owner;
 DELETE FROM suspended_members WHERE EXISTS(SELECT 1 FROM networks WHERE id=suspended_members.network AND owner=suspended_members.person);
 DELETE FROM members WHERE (network,person) IN (SELECT network,person FROM suspended_members);`);
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='library_records'").get()) unshare(db);
    }
    // Only the final owner is authoritative. A later membership edit can outlive a failed handover.
    db.exec(`
      INSERT INTO members(network,person,role)
        SELECT n.id,n.owner,r.id FROM networks n JOIN roles r ON r.network=n.id
        WHERE json_extract(r.value,'$.builtIn') AND json_extract(r.value,'$.name')='Owner'
        ON CONFLICT(network,person) DO UPDATE SET role=excluded.role WHERE role<>excluded.role;
      DELETE FROM suspended_members WHERE (network,person) IN (SELECT id,owner FROM networks);
      INSERT OR REPLACE INTO suspended_members
        SELECT m.* FROM members m JOIN networks n ON n.id=m.network JOIN roles r ON r.id=m.role
        WHERE m.person<>n.owner AND json_extract(r.value,'$.builtIn') AND json_extract(r.value,'$.name')='Owner';
      DELETE FROM members WHERE (network,person) IN (SELECT network,person FROM suspended_members);
      UPDATE suspended_members SET role=(SELECT id FROM roles r WHERE r.network=suspended_members.network
        AND json_extract(value,'$.builtIn') AND json_extract(value,'$.name')='Admin')
        WHERE role IN (SELECT id FROM roles WHERE json_extract(value,'$.builtIn') AND json_extract(value,'$.name')='Owner');
    `);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='library_records'").get())
      dropDeparted(db);
    db.prepare('UPDATE revisions SET access=max(access+1,?,?)').run(high + 1, Date.now() * 1024);
    if (start)
      db.prepare(highWater.replace('INTO removal_log', 'INTO recovery.removal_log')).run(
        db.prepare('SELECT access FROM revisions').get()?.access ?? 0,
      );
  });
  return {
    erasures: erasures.filter((e) => !deletedNetworks.has(e.network)),
    deletedNetworks,
    report,
  };
}
