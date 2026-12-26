import type { Mailer } from '../identity/accounts';
import type { CloudContext, CloudModule, Lifecycle } from '../module';
import { registerActivity } from './activity';
import { registerGrants } from './grants';
import { registerInvites } from './invites';
import { registerMembers } from './members';
import { registerNetworks } from './networks';
import { registerRequests } from './requests';
import { registerRoles } from './roles';
import { registerSpaces } from './spaces';
import { suspendedSchema } from './suspended';

const schema = `
CREATE TABLE brought(network TEXT,machine TEXT REFERENCES devices ON DELETE CASCADE,person TEXT,PRIMARY KEY(network,machine),FOREIGN KEY(network,person) REFERENCES members ON DELETE CASCADE);
CREATE TABLE transfers(network TEXT PRIMARY KEY,recipient TEXT,at INTEGER,FOREIGN KEY(network,recipient) REFERENCES members ON DELETE CASCADE);
CREATE TABLE invites(id TEXT PRIMARY KEY,network TEXT,author TEXT,token TEXT UNIQUE,role TEXT REFERENCES roles ON DELETE CASCADE,email TEXT,shares TEXT,expires INTEGER,waiting TEXT REFERENCES persons ON DELETE CASCADE,FOREIGN KEY(network,author) REFERENCES members ON DELETE CASCADE);
CREATE TABLE grants(id TEXT PRIMARY KEY,network TEXT,author TEXT,recipient TEXT,resource TEXT,level TEXT,agents INTEGER,at INTEGER,UNIQUE(network,recipient,resource),FOREIGN KEY(network,author) REFERENCES members ON DELETE CASCADE,FOREIGN KEY(network,recipient) REFERENCES members ON DELETE CASCADE);
CREATE TABLE assigned(machine TEXT REFERENCES devices ON DELETE CASCADE,session TEXT,space TEXT REFERENCES spaces ON DELETE CASCADE,PRIMARY KEY(machine,session));
CREATE TABLE requests(id TEXT PRIMARY KEY,network TEXT,person TEXT,owner TEXT,resource TEXT,at INTEGER,UNIQUE(person,resource),FOREIGN KEY(network,person) REFERENCES members ON DELETE CASCADE,FOREIGN KEY(network,owner) REFERENCES members ON DELETE CASCADE);
CREATE TABLE security(at INTEGER,who TEXT REFERENCES persons ON DELETE CASCADE,what TEXT,device TEXT);
CREATE TABLE revisions(access INTEGER);
INSERT INTO revisions VALUES(1);
CREATE TRIGGER end_space AFTER DELETE ON spaces BEGIN
 DELETE FROM grants WHERE json_extract(resource,'$.kind')='space' AND json_extract(resource,'$.id')=old.id;
 DELETE FROM requests WHERE json_extract(resource,'$.kind')='space' AND json_extract(resource,'$.id')=old.id;
END;
CREATE TRIGGER end_space_share AFTER DELETE ON grants WHEN json_extract(old.resource,'$.kind')='space' BEGIN
 DELETE FROM space_people WHERE space=json_extract(old.resource,'$.id') AND person=old.recipient;
 DELETE FROM assigned WHERE space=json_extract(old.resource,'$.id') AND machine IN (SELECT id FROM devices WHERE person=old.recipient);
END;
CREATE TRIGGER end_device AFTER UPDATE OF revoked ON devices WHEN new.revoked=1 BEGIN
 DELETE FROM grants WHERE coalesce(json_extract(resource,'$.machine'),json_extract(resource,'$.id'))=new.id;
 DELETE FROM requests WHERE coalesce(json_extract(resource,'$.machine'),json_extract(resource,'$.id'))=new.id;
 DELETE FROM assigned WHERE machine=new.id;
 DELETE FROM brought WHERE machine=new.id;
 INSERT INTO security VALUES(unixepoch()*1000,new.person,'revoked',new.id);
END;
CREATE TRIGGER new_session AFTER INSERT ON sessions WHEN new.browser=1 BEGIN
 INSERT INTO security VALUES(new.expires-2592000000,new.person,'signed-in',new.device);
END;
${['grants', 'members', 'brought', 'assigned', 'space_people', 'devices', 'roles', 'networks', 'spaces'].flatMap((table) => ['INSERT', 'DELETE', ...(table === 'devices' ? ['UPDATE OF revoked,sign'] : ['UPDATE'])].map((action) => `CREATE TRIGGER revision_${table}_${action.split(' ')[0]} AFTER ${action} ON ${table} BEGIN UPDATE revisions SET access=access+1; END;`)).join('\n')}`;
const limits = `
CREATE TABLE homes(person TEXT PRIMARY KEY REFERENCES persons ON DELETE CASCADE,network TEXT REFERENCES networks ON DELETE CASCADE);
INSERT INTO homes SELECT owner,min(id) FROM networks GROUP BY owner;
CREATE TABLE sent_invites(person TEXT REFERENCES persons ON DELETE CASCADE,at INTEGER);
CREATE INDEX grant_author ON grants(author);
CREATE INDEX grant_recipient ON grants(recipient);
CREATE INDEX activity_id ON activity(json_extract(value,'$.id'));
CREATE TABLE control_history(network TEXT REFERENCES networks ON DELETE CASCADE,machine TEXT REFERENCES devices ON DELETE CASCADE,session TEXT,person TEXT REFERENCES persons ON DELETE CASCADE,PRIMARY KEY(network,machine,session,person));
`;
export type Emit = (event: Lifecycle) => void;
export function createPeopleModule(
  ctx: CloudContext,
  options: { origin: string; emit: Emit; mailer?: Mailer },
): CloudModule {
  return {
    migrations: [
      { name: 'suspended-members', sql: suspendedSchema },
      { name: 'people', sql: schema },
      { name: 'homes-and-limits', sql: limits },
      {
        name: 'activity-time',
        sql: "CREATE INDEX activity_at ON activity(json_extract(value,'$.at')); CREATE INDEX security_at ON security(at); CREATE INDEX spaces_network ON spaces(network,owner);",
      },
      {
        name: 'invite-renewals',
        sql: 'CREATE TABLE invite_renewals(person TEXT REFERENCES persons ON DELETE CASCADE,at INTEGER); CREATE INDEX invite_renewals_by_person ON invite_renewals(person,at);',
      },
      {
        name: 'invite-retries',
        sql: 'CREATE TABLE invite_retries(id TEXT PRIMARY KEY,nonce TEXT NOT NULL,expires INTEGER NOT NULL);',
      },
      {
        name: 'creation-retries',
        sql: `
        CREATE TABLE space_retries(id TEXT PRIMARY KEY,digest TEXT NOT NULL);
        ALTER TABLE invite_retries RENAME TO legacy_retries;
        CREATE TABLE invite_retries(id TEXT PRIMARY KEY,nonce TEXT,digest TEXT);
        INSERT INTO invite_retries SELECT r.id,iif(i.id IS NULL,NULL,r.nonce),NULL FROM legacy_retries r LEFT JOIN invites i ON i.id=r.id;
        DROP TABLE legacy_retries;
        CREATE TRIGGER retire_invite AFTER DELETE ON invites BEGIN
          UPDATE invite_retries SET nonce=NULL WHERE id=old.id;
        END;
      `,
      },
      {
        // An engine that hasn't heard yet that a session was taken out still reports it in that space.
        name: 'withdrawn-sessions',
        sql: 'CREATE TABLE withdrawn(machine TEXT REFERENCES devices ON DELETE CASCADE,session TEXT,space TEXT REFERENCES spaces ON DELETE CASCADE,PRIMARY KEY(machine,session));',
      },
      {
        name: 'invite-mail-result',
        sql: 'ALTER TABLE invite_retries ADD COLUMN mailed INTEGER DEFAULT 0;',
      },
      {
        name: 'retry-retention',
        // Older entries have no creation time. Give them one full window from upgrade.
        sql: ['space_retries', 'invite_retries']
          .map(
            (table) => `
          ALTER TABLE ${table} ADD COLUMN created INTEGER NOT NULL DEFAULT 0;
          UPDATE ${table} SET created=network_clock();
          CREATE INDEX ${table}_created ON ${table}(created);`,
          )
          .join('\n'),
      },
      {
        name: 'joined-invites',
        sql: `CREATE TABLE joined_invites(token TEXT PRIMARY KEY,network TEXT,person TEXT,expires INTEGER,
        FOREIGN KEY(network,person) REFERENCES members ON DELETE CASCADE);
        CREATE INDEX joined_invites_member ON joined_invites(network, person);
        CREATE INDEX joined_invites_expiry ON joined_invites(expires);`,
      },
      {
        name: 'declined-invites',
        sql: `CREATE TABLE declined_invites(token TEXT PRIMARY KEY,network TEXT REFERENCES networks ON DELETE CASCADE,person TEXT REFERENCES persons ON DELETE CASCADE,expires INTEGER);
        CREATE INDEX declined_invites_expiry ON declined_invites(expires);
        CREATE INDEX declined_invites_person ON declined_invites(person);
        CREATE INDEX declined_invites_network ON declined_invites(network);`,
      },
      { name: 'access-request-level', sql: 'ALTER TABLE requests ADD COLUMN level TEXT;' },
      {
        // Without it an engine that still has the project would make a deleted space again.
        name: 'deleted-spaces',
        sql: 'CREATE TABLE deleted_spaces(space TEXT PRIMARY KEY,owner TEXT REFERENCES persons ON DELETE CASCADE,at INTEGER) STRICT;',
      },
    ],
    register(app) {
      registerRoles(app, ctx);
      registerNetworks(app, ctx, options.emit);
      registerMembers(app, ctx, options.emit);
      registerInvites(app, ctx, options);
      registerGrants(app, ctx);
      registerSpaces(app, ctx, options.emit);
      registerRequests(app, ctx);
      registerActivity(app, ctx);
    },
    tick(now) {
      const retryCutoff = now - 90 * 86400000;
      ctx.db.prepare('DELETE FROM space_retries WHERE created<=?').run(retryCutoff);
      ctx.db.prepare('DELETE FROM invite_retries WHERE created<=?').run(retryCutoff);
      ctx.db.prepare('DELETE FROM invite_renewals WHERE at<=?').run(now - 3600000);
      const cutoff = now - 400 * 86400000;
      ctx.db.prepare("DELETE FROM activity WHERE json_extract(value,'$.at')<=?").run(cutoff);
      ctx.db.prepare('DELETE FROM security WHERE at IS NULL OR at<=?').run(cutoff);
      ctx.db.prepare('DELETE FROM sent_invites WHERE at<=?').run(now - 86400000);
      ctx.db.prepare('DELETE FROM declined_invites WHERE expires<=?').run(now);
      ctx.db.prepare('DELETE FROM joined_invites WHERE expires<=?').run(now);
      ctx.db.prepare('DELETE FROM invites WHERE expires<=?').run(now);
    },
    async close() {},
  };
}
