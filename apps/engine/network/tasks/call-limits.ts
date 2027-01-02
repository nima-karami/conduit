import type { DatabaseSync } from 'node:sqlite';
import type { Principal } from '@conduit/protocol/network/access';
import {
  OTHER_ACT_RATE_PER_MACHINE,
  SHOW_RATE_PER_MACHINE,
} from '@conduit/workspace/conduit-mcp/rate-limits';

const MINUTE = 60_000;
const DAY = 86_400_000;
/** What agents of one other machine may have carried out here, whichever of its agents they name: it makes those names up. */
const TAKEN = [
  { within: MINUTE, calls: 120 },
  { within: DAY, calls: 5000 },
];
/** Whatever they ask in a minute, refused or not: looking something up costs work too. */
const ASKED = 300;
/** All machines of one other person together, or more machines would mean more calls. */
const PERSON = 3;
/** Tools of one other person in a minute. Each machine's own limits are with the tools. */
const TOOLS = {
  read: SHOW_RATE_PER_MACHINE * PERSON,
  act: OTHER_ACT_RATE_PER_MACHINE * PERSON,
};

type Agent = Extract<Principal, { via: 'agent' }>;
/** Limits for agents on other machines. `owner`'s own machines have only those of one machine. */
export function createCallLimits(db: DatabaseSync, owner: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS engine_taken(
 machine TEXT NOT NULL,person TEXT NOT NULL,at INTEGER NOT NULL
 ) STRICT;
 CREATE INDEX IF NOT EXISTS taken_machine ON engine_taken(machine,at);
 CREATE INDEX IF NOT EXISTS taken_person ON engine_taken(person,at);
 CREATE INDEX IF NOT EXISTS taken_at ON engine_taken(at)`);
  const old = db.prepare('DELETE FROM engine_taken WHERE at<=?');
  // A clock that ran ahead leaves rows from the future. They would count until it is that late.
  const counts = {
    machine: db.prepare(
      'SELECT count(*) AS n FROM engine_taken WHERE machine=? AND at>? AND at<=?',
    ),
    person: db.prepare('SELECT count(*) AS n FROM engine_taken WHERE person=? AND at>? AND at<=?'),
  };
  const add = db.prepare('INSERT INTO engine_taken VALUES(?,?,?)');
  const remove = db.prepare('DELETE FROM engine_taken WHERE rowid=?');
  const asked = new Map<string, number[]>();
  function recent(key: string, now: number) {
    const times = (asked.get(key) ?? []).filter((at) => at > now - MINUTE && at <= now);
    asked.set(key, times);
    return times;
  }
  function room(by: keyof typeof counts, id: string, times: number, now: number) {
    return TAKEN.every(
      ({ within, calls }) => Number(counts[by].get(id, now - within, now)?.n) < calls * times,
    );
  }
  return {
    /**
     * Takes a place before the work begins, so that calls that come together can't all find the last one free. Null:
     * there is none. Whoever gets one calls it when nothing was done.
     */
    enter({ device, person }: Agent, kind: 'call' | keyof typeof TOOLS): (() => void) | null {
      const now = Date.now();
      const asking = [{ key: `machine ${device}`, most: ASKED }];
      if (person !== owner) {
        asking.push({ key: `person ${person}`, most: ASKED * PERSON });
        if (kind !== 'call') asking.push({ key: `${kind} ${person}`, most: TOOLS[kind] });
      }
      const windows = asking.map(({ key, most }) => ({ times: recent(key, now), most }));
      if (windows.some(({ times, most }) => times.length >= most)) return null;
      for (const { times } of windows) times.push(now);
      if (kind !== 'call') return () => {};
      if (!room('machine', device, 1, now)) return null;
      if (person !== owner && !room('person', person, PERSON, now)) return null;
      old.run(now - DAY);
      const { lastInsertRowid } = add.run(device, person, now);
      return () => void remove.run(lastInsertRowid);
    },
  };
}
