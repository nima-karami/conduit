import { randomUUID } from 'node:crypto';
import { permission, role } from '@conduit/protocol/network/access';
import { activityEntry } from '@conduit/protocol/network/cloud-api';
import type { CloudContext, Lifecycle } from '../module';
import { createPasskeys } from './passkeys';
import { authenticate, check } from './sessions';

export const schema = `
CREATE TABLE persons(id TEXT PRIMARY KEY,name TEXT,email TEXT UNIQUE,picture TEXT,prefs TEXT DEFAULT '{"lastView":"dashboard","showHiddenFolders":false,"spaces":{}}');
CREATE TABLE providers(provider TEXT,subject TEXT,person TEXT REFERENCES persons ON DELETE CASCADE,PRIMARY KEY(provider,subject), UNIQUE(person,provider));
CREATE TABLE networks(id TEXT PRIMARY KEY,name TEXT,owner TEXT REFERENCES persons ON DELETE CASCADE);
CREATE TABLE roles(id TEXT PRIMARY KEY,network TEXT REFERENCES networks ON DELETE CASCADE,value TEXT);
CREATE TABLE members(network TEXT REFERENCES networks ON DELETE CASCADE,person TEXT REFERENCES persons ON DELETE CASCADE,role TEXT REFERENCES roles ON DELETE CASCADE,PRIMARY KEY(network,person));
CREATE TABLE spaces(id TEXT PRIMARY KEY,network TEXT REFERENCES networks ON DELETE CASCADE,owner TEXT REFERENCES persons ON DELETE CASCADE,name TEXT);
CREATE TABLE space_people(space TEXT REFERENCES spaces ON DELETE CASCADE,person TEXT REFERENCES persons ON DELETE CASCADE,PRIMARY KEY(space,person));
CREATE TABLE activity(network TEXT REFERENCES networks ON DELETE CASCADE,value TEXT);
CREATE TABLE devices(id TEXT PRIMARY KEY,person TEXT REFERENCES persons ON DELETE CASCADE,kind TEXT,name TEXT,system TEXT,seen INTEGER,revoked INTEGER DEFAULT 0,sign TEXT,details TEXT,certificate TEXT);
CREATE UNIQUE INDEX device_key ON devices(sign) WHERE revoked=0;
CREATE TABLE sessions(token TEXT PRIMARY KEY,person TEXT REFERENCES persons ON DELETE CASCADE,device TEXT REFERENCES devices ON DELETE CASCADE,expires INTEGER,browser INTEGER,providerAt INTEGER);
CREATE TABLE flows(id TEXT PRIMARY KEY,kind TEXT,person TEXT REFERENCES persons ON DELETE CASCADE,value TEXT,expires INTEGER);
CREATE TABLE passkeys(id TEXT PRIMARY KEY,person TEXT REFERENCES persons ON DELETE CASCADE,name TEXT,addedAt INTEGER,key BLOB,counter INTEGER);
CREATE TABLE joins(code TEXT PRIMARY KEY,secret TEXT UNIQUE,details TEXT,expires INTEGER,person TEXT REFERENCES persons ON DELETE CASCADE,machine TEXT REFERENCES devices ON DELETE CASCADE,state TEXT);
CREATE TABLE desktop(id TEXT PRIMARY KEY,details TEXT,expires INTEGER,person TEXT REFERENCES persons ON DELETE CASCADE,code TEXT,tries INTEGER DEFAULT 0);
CREATE TABLE challenges(id TEXT PRIMARY KEY,device TEXT REFERENCES devices ON DELETE CASCADE,nonce TEXT,expires INTEGER);
`;
export function createContext(
  db: CloudContext['db'],
  clock: () => number,
  libraryRoot: string,
  origin: string,
  notify: CloudContext['notify'],
) {
  const listeners = new Set<(event: Lifecycle) => void>();
  const passkeys = createPasskeys(db, clock, origin);
  const ctx: CloudContext = {
    db,
    clock,
    libraryRoot,
    notify,
    authenticate: (req) => authenticate({ db, clock }, req),
    devicesOf: (person) =>
      db
        .prepare('SELECT id FROM devices WHERE person=? AND revoked=0')
        .all(person)
        .map((r) => String(r.id)),
    members: (network) =>
      db
        .prepare('SELECT person FROM members WHERE network=?')
        .all(network)
        .map((r) => String(r.person)),
    ownerOf: (network) =>
      db.prepare('SELECT owner FROM networks WHERE id=?').get(network)?.owner?.toString() ?? null,
    spaceNetwork: (space) =>
      db.prepare('SELECT network FROM spaces WHERE id=?').get(space)?.network?.toString() ?? null,
    spaceMembers: (space) =>
      db
        .prepare(
          'SELECT person FROM space_people WHERE space=? UNION SELECT owner FROM spaces s JOIN members m ON m.network=s.network AND m.person=s.owner WHERE s.id=?',
        )
        .all(space, space)
        .map((r) => String(r.person)),
    roleOf(person, network) {
      const row = db
        .prepare(
          'SELECT value FROM members m JOIN roles r ON m.role=r.id WHERE m.person=? AND m.network=?',
        )
        .get(person, network);
      return row ? role.parse(JSON.parse(String(row.value))) : null;
    },
    permit: (person, network, p) => ctx.roleOf(person, network)?.permissions.includes(p) ?? false,
    record(network, entry) {
      const value = activityEntry.parse({ ...entry, id: randomUUID(), at: clock() });
      db.prepare('INSERT INTO activity VALUES(?,?)').run(network, JSON.stringify(value));
    },
    onLifecycle(listener) {
      listeners.add(listener);
    },
    ...passkeys,
  };
  return {
    ctx,
    emit(event: Lifecycle) {
      for (const fn of listeners) fn(event);
    },
  };
}
export function createPerson(
  ctx: CloudContext,
  user: { name: string; email: string; picture?: string },
) {
  const { db } = ctx;
  const id = randomUUID();
  db.prepare('INSERT INTO persons(id,name,email,picture) VALUES(?,?,?,?)').run(
    id,
    user.name,
    user.email,
    user.picture ?? null,
  );
  ensureHome(ctx, id);
  return id;
}
export function ensureHome(ctx: Pick<CloudContext, 'db'>, id: string) {
  const { db } = ctx;
  const user = db.prepare('SELECT name FROM persons WHERE id=?').get(id);
  check(user);
  const owned = db.prepare('SELECT id FROM networks WHERE owner=? ORDER BY id LIMIT 1').get(id);
  if (owned) {
    db.prepare('INSERT OR REPLACE INTO homes VALUES(?,?)').run(id, owned.id);
    return;
  }
  const network = randomUUID();
  db.prepare('INSERT INTO networks VALUES(?,?,?)').run(
    network,
    `${String(user.name).split(/\s/)[0].slice(0, 70)}'s network`,
    id,
  );
  for (const [name, count] of [
    ['Owner', 9],
    ['Admin', 8],
    ['Member', 3],
    ['Guest', 0],
  ] as const) {
    const value = role.parse({
      id: randomUUID(),
      name,
      builtIn: true,
      permissions: permission.options.slice(0, count),
      maxLevel: 'control-start',
      revision: 1,
    });
    db.prepare('INSERT INTO roles VALUES(?,?,?)').run(value.id, network, JSON.stringify(value));
    if (name === 'Owner')
      db.prepare('INSERT INTO members VALUES(?,?,?)').run(network, id, value.id);
  }
  db.prepare('INSERT OR REPLACE INTO homes VALUES(?,?)').run(id, network);
}
export type Mailer = (to: string, subject: string, text: string) => Promise<void>;
