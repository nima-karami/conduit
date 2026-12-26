import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { networkTransaction } from '@conduit/node-support/database';
import type { AccessSnapshot, Grant } from '@conduit/protocol/network/access';
import type { PersonEntry } from '@conduit/protocol/network/directory';
import { z } from 'zod';

const memberList = z.array(z.string());
const departure = z.object({
  id: z.string(),
  person: z.string(),
  sessions: z.array(z.string()),
  grants: z.array(z.string()),
});

export interface StartedSession {
  id: string;
  name: string;
  starter: string;
  running: boolean;
  exited?: boolean;
}

export type DepartureChoice = 'Keep' | 'Stop';

export interface DepartureRequest {
  id: string;
  name: string;
  sessions: readonly { id: string; name: string }[];
}

const versionOf = (grant: Grant) => `${grant.id}:${grant.at}`;

export function createDepartures(
  db: DatabaseSync,
  sessions: () => readonly StartedSession[],
  stop: (session: string) => Promise<void>,
  warn: () => void,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS departure_members (revision INTEGER, network TEXT, people TEXT) STRICT;
    CREATE TABLE IF NOT EXISTS departure_history (data TEXT) STRICT;
    CREATE TABLE IF NOT EXISTS departure_names (person TEXT PRIMARY KEY, name TEXT) STRICT;
    CREATE TABLE IF NOT EXISTS departure_decisions (id TEXT PRIMARY KEY, choice TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS departure_pending_stops (session TEXT PRIMARY KEY) STRICT;`);
  const baseline = db.prepare('SELECT revision, network, people FROM departure_members').get();
  let network = String(baseline?.network ?? '');
  let revision = Number(baseline?.revision ?? -1);
  let members = new Set(memberList.parse(JSON.parse(String(baseline?.people ?? '[]'))));
  const history = db
    .prepare('SELECT data FROM departure_history ORDER BY rowid')
    .all()
    .map((row) => departure.parse(JSON.parse(String(row.data))));
  const names = new Map(
    db
      .prepare('SELECT person, name FROM departure_names')
      .all()
      .map((row) => [String(row.person), String(row.name)]),
  );
  const save = db.prepare('INSERT INTO departure_history VALUES (?)');
  const write = db.prepare('INSERT INTO departure_members VALUES (?, ?, ?)');
  const forget = db.prepare('DELETE FROM departure_members');
  const remember = db.prepare('INSERT OR REPLACE INTO departure_names VALUES (?, ?)');
  const decided = new Set(
    db
      .prepare('SELECT id FROM departure_decisions')
      .all()
      .map((row) => String(row.id)),
  );
  const saveDecision = db.prepare('INSERT INTO departure_decisions VALUES (?, ?)');
  const queueStop = db.prepare('INSERT OR IGNORE INTO departure_pending_stops VALUES (?)');
  const pendingStops = db.prepare('SELECT session FROM departure_pending_stops');
  const pendingStop = db.prepare('SELECT 1 FROM departure_pending_stops WHERE session=?');
  const stopped = db.prepare('DELETE FROM departure_pending_stops WHERE session=?');
  const stopping = new Set<string>();
  let closed = false;
  const blocked = new Map<string, Map<string, Set<string>>>();
  const departed = new Set<string>();
  function rememberLimits(entry: z.infer<typeof departure>) {
    departed.add(entry.person);
    const grants = new Set(entry.grants);
    for (const session of entry.sessions) {
      const people = blocked.get(session) ?? new Map<string, Set<string>>();
      people.set(entry.person, grants);
      blocked.set(session, people);
    }
  }
  for (const entry of history) rememberLimits(entry);
  function requests(): DepartureRequest[] {
    if (!history.length) return [];
    const running = new Map(
      sessions()
        .filter((row) => row.running)
        .map((row) => [row.id, row]),
    );
    const result: DepartureRequest[] = [];
    const included = new Set<string>();
    for (const entry of history.toReversed()) {
      const active = entry.sessions.flatMap((id) => {
        const session = running.get(id);
        if (!session || included.has(id)) return [];
        included.add(id);
        return [{ id, name: session.name }];
      });
      if (active.length && !decided.has(entry.id))
        result.push({
          id: entry.id,
          name: names.get(entry.person) ?? entry.person,
          sessions: active,
        });
    }
    return result;
  }
  return {
    limits(person: string, session: string): ReadonlySet<string> | undefined {
      return blocked.get(session)?.get(person);
    },
    candidates() {
      return [...blocked].map(([session, people]) => ({ session, people: [...people.keys()] }));
    },
    accepted(snapshot: AccessSnapshot) {
      const { ownerMembers } = snapshot;
      if (ownerMembers === undefined || snapshot.revision <= revision) return;
      const present = new Set(ownerMembers.people);
      // A home handover changes the baseline. The Cloud still removes grants for anyone who left.
      const gone =
        ownerMembers.network === network
          ? [...members].filter((person) => !present.has(person) && person !== snapshot.owner)
          : [];

      const started = gone.length ? sessions() : [];
      const entries = gone.flatMap((person) => {
        const ids = started.filter((row) => row.starter === person).map((row) => row.id);
        return ids.length
          ? [
              {
                id: randomUUID(),
                person,
                sessions: ids,
                grants: snapshot.grants.filter((grant) => grant.to === person).map(versionOf),
              },
            ]
          : [];
      });
      networkTransaction(db, () => {
        forget.run();
        write.run(snapshot.revision, ownerMembers.network, JSON.stringify(ownerMembers.people));
        for (const entry of entries) save.run(JSON.stringify(entry));
      });
      for (const entry of entries) {
        history.push(entry);
        rememberLimits(entry);
      }
      revision = snapshot.revision;
      network = ownerMembers.network;
      members = present;
    },
    rememberNames(people: readonly PersonEntry[]) {
      for (const { id, name } of people) {
        if ((!members.has(id) && !departed.has(id)) || names.get(id) === name) continue;
        remember.run(id, name);
        names.set(id, name);
      }
    },
    requests,
    decide(id: string, choice: DepartureChoice) {
      if (closed) return false;
      const group = requests().find((request) => request.id === id);
      if (!group) return false;
      networkTransaction(db, () => {
        saveDecision.run(id, choice);
        if (choice === 'Stop') for (const session of group.sessions) queueStop.run(session.id);
      });
      decided.add(id);
      return true;
    },
    confirmExit(session: string) {
      if (!closed) stopped.run(session);
    },
    resumeStops() {
      if (closed) return;
      const pending = pendingStops.all();
      if (!pending.length) return;
      const known = new Map(sessions().map((session) => [session.id, session]));
      for (const row of pending) {
        const id = String(row.session);
        const session = known.get(id);
        if (!session?.running) {
          // During startup, an absent session may still belong to a running agent.
          if (session?.exited) stopped.run(id);
          continue;
        }
        if (stopping.has(id)) continue;
        stopping.add(id);
        void Promise.resolve()
          .then(() => {
            if (!closed && pendingStop.get(id)) return stop(id);
          })
          .then(() => {
            if (!closed) stopped.run(id);
          })
          .catch(() => {
            if (!closed) warn();
          })
          .finally(() => stopping.delete(id));
      }
    },
    close() {
      closed = true;
    },
  };
}
